import mongoose from 'mongoose';
import QuizLead from '../models/QuizLead.js';
import User from '../models/User.js';
import { sendAppEmail } from './brevoMail.js';
import { relanceDelaysHours, relanceDryRun } from '../utils/appSignup.js';
import { quizEmail } from '../utils/quizMessages.js';
import {
  QUIZ_CONSENT_SOURCE, QUIZ_RELANCE_MAX_STEP, QUIZ_RESULT_MAX, QUIZ_RESULT_MIN_MS,
  quizRelanceDecision, quizTargetUrl, quizUnsubscribeUrl, validateQuizResult, validateQuizStart, verifyQuizUnsubscribeToken,
} from '../utils/quizLead.js';

const LOCK_MS = 10 * 60 * 1000;

export class QuizLeadError extends Error {
  constructor(code) { super(code); this.statusCode = 400; this.code = code; }
}

export function buildQuizEmail(lead, kind, env = process.env) {
  // Désabonnement proposé dès que la personne a donné son accord (y compris dans l'e-mail du résultat).
  const unsub = lead.consent === true && !lead.unsubscribedAt ? quizUnsubscribeUrl(lead, env) : null;
  const m = quizEmail({ kind, lang: lead.lang, offer: lead.offer || null, url: quizTargetUrl(lead, env), unsubscribeUrl: unsub });
  return { to: lead.email, ...m, ...(unsub ? { headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {}) };
}

const defaultDeps = () => ({
  now: () => new Date(),
  env: process.env,
  log: (...a) => console.log(...a),
  upsert: (email, update) => QuizLead.collection.updateOne({ email }, update, { upsert: true }),
  update: (filter, update) => QuizLead.collection.updateOne(filter, update),
  claim: (filter, update) => QuizLead.collection.findOneAndUpdate(filter, update, { returnDocument: 'after', includeResultMetadata: false }),
  candidates: () => QuizLead.find({ consent: true, unsubscribedAt: null, 'relance.stoppedAt': null, 'relance.step': { $lt: QUIZ_RELANCE_MAX_STEP } }).sort({ 'relance.from': 1 }).limit(500).lean(),
  hasAccount: async (email) => Boolean(await User.exists({ email })),
  sendEmail: (mail) => sendAppEmail(mail),
});

export function createQuizLeadService(overrides = {}) {
  const d = { ...defaultDeps(), ...overrides };
  return {
    /** Début du quiz : adresse et accord. Un accord n'est jamais retiré par un nouveau passage, ni redonné après un désabonnement. */
    async start(body) {
      const v = validateQuizStart(body);
      if (!v.ok) throw new QuizLeadError(v.code);
      const { email, lang, consent, utm } = v.value;
      const now = d.now();
      await d.upsert(email, {
        $set: { lang },
        $setOnInsert: {
          email, offer: null, number: null, consent, consentAt: consent ? now : null, consentSource: consent ? QUIZ_CONSENT_SOURCE : null,
          unsubscribedAt: null, utm, startedAt: now, completedAt: null, result: { sentCount: 0, lastSentAt: null },
          relance: { step: 0, dryRunStep: 0, from: consent ? now : null, lastSentAt: null, lockUntil: null, stoppedAt: null, stopReason: null },
        },
      });
      if (consent) {
        await d.update({ email, consent: false, unsubscribedAt: null }, { $set: { consent: true, consentAt: now, consentSource: QUIZ_CONSENT_SOURCE, 'relance.from': now } });
      }
      return { success: true };
    },

    /** Fin du quiz : offre conseillée enregistrée, puis e-mail du résultat (limité par adresse). Réponse identique dans tous les cas. */
    async complete(body) {
      const v = validateQuizResult(body);
      if (!v.ok) throw new QuizLeadError(v.code);
      const { email, lang, offer, number } = v.value;
      const now = d.now();
      await d.update({ email }, { $set: { offer, number, lang, completedAt: now } });
      const lead = await d.claim(
        { email, 'result.sentCount': { $lt: QUIZ_RESULT_MAX }, $or: [{ 'result.lastSentAt': null }, { 'result.lastSentAt': { $lt: new Date(now.getTime() - QUIZ_RESULT_MIN_MS) } }] },
        { $set: { 'result.lastSentAt': now }, $inc: { 'result.sentCount': 1 } },
      );
      const background = lead
        ? Promise.resolve().then(() => d.sendEmail(buildQuizEmail(lead, 'result', d.env))).then(() => true).catch(async (err) => {
          d.log(`[quiz] résultat non envoyé (${String(lead._id)}) : ${err?.message || err}`);
          await d.update({ _id: lead._id }, { $set: { 'result.lastSentAt': null }, $inc: { 'result.sentCount': -1 } }).catch(() => undefined);
          return false;
        })
        : Promise.resolve(false);
      return { response: { success: true }, background };
    },

    async unsubscribe(token) {
      const id = verifyQuizUnsubscribeToken(token, d.env);
      if (!id) return false;
      const at = d.now();
      await d.update({ _id: new mongoose.Types.ObjectId(id), unsubscribedAt: null }, { $set: { unsubscribedAt: at, 'relance.stoppedAt': at, 'relance.stopReason': 'unsubscribed' } });
      return true;
    },

    /** Un passage des relances : même calendrier et même mode simulation que les comptes de l'app (NOMAD_RELANCE_*). */
    async runRelances() {
      const now = d.now();
      const dryRun = relanceDryRun(d.env);
      const out = { quiz: true, examined: 0, sent: 0, simulated: 0, stopped: 0, failed: 0, dryRun };
      for (const lead of (await d.candidates()) || []) {
        out.examined++;
        try {
          const dec = quizRelanceDecision(lead, { now, hasAccount: await d.hasAccount(lead.email), delaysHours: relanceDelaysHours(d.env) });
          if (dec.action === 'stop') {
            await d.update({ _id: lead._id, 'relance.stoppedAt': null }, { $set: { 'relance.stoppedAt': now, 'relance.stopReason': dec.reason } });
            out.stopped++;
          }
          if (dec.action !== 'send') continue;
          if (dryRun) {
            if ((lead.relance?.dryRunStep || 0) < dec.step) {
              d.log(`[quiz] simulation : relance ${dec.step} (${String(lead._id)})`);
              await d.update({ _id: lead._id }, { $set: { 'relance.dryRunStep': dec.step } });
              out.simulated++;
            }
            continue;
          }
          const got = await d.claim(
            { _id: lead._id, 'relance.step': dec.step - 1, unsubscribedAt: null, $or: [{ 'relance.lockUntil': null }, { 'relance.lockUntil': { $lt: now } }] },
            { $set: { 'relance.lockUntil': new Date(now.getTime() + LOCK_MS) } },
          );
          if (!got) continue;
          try {
            await d.sendEmail(buildQuizEmail(got, `relance${dec.step}`, d.env));
          } catch (err) {
            await d.update({ _id: lead._id }, { $set: { 'relance.lockUntil': null } });
            throw err;
          }
          await d.update({ _id: lead._id }, { $set: { 'relance.step': dec.step, 'relance.lastSentAt': now, 'relance.lockUntil': null } });
          out.sent++;
        } catch (err) {
          d.log(`[quiz] relance en échec (${String(lead._id)}) : ${err?.message || err}`);
          out.failed++;
        }
      }
      return out;
    },
  };
}

export const quizLeadService = createQuizLeadService();
