/** Quiz public NOMAD / EXPAT : validation, calendrier des relances, liens (fonctions pures, testées sans base). */
import crypto from 'crypto';
import { normalizeEmail, publicApiBase, relanceDelaysHours } from './appSignup.js';

export const QUIZ_LANGS = Object.freeze(['fr', 'en', 'es', 'ar']);
export const QUIZ_OFFERS = Object.freeze(['nomad', 'expat']);
export const QUIZ_NUMBERS = Object.freeze(['FR', 'GB', 'US', 'CA']);
export const QUIZ_CONSENT_SOURCE = 'quiz-nomad';
export const QUIZ_RELANCE_MAX_STEP = 2;
export const QUIZ_RELANCE_MAX_AGE_DAYS = 14;
/** E-mail du résultat : au plus un toutes les 10 minutes et trois en tout par adresse (la page est publique). */
export const QUIZ_RESULT_MIN_MS = 10 * 60 * 1000;
export const QUIZ_RESULT_MAX = 3;

const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
const UTM_SAFE = /^[A-Za-z0-9_\-.~+ ]{1,100}$/;
const HOUR = 3600 * 1000;

const langOf = (v) => {
  const l = typeof v === 'string' ? v.slice(0, 2).toLowerCase() : '';
  return QUIZ_LANGS.includes(l) ? l : 'en';
};
const emailOf = (v) => {
  const e = normalizeEmail(v);
  return e && e.length <= 254 && EMAIL_RE.test(e) ? e : null;
};
const obj = (b) => (b && typeof b === 'object' && !Array.isArray(b) ? b : {});

export function validateQuizStart(body) {
  const b = obj(body);
  const email = emailOf(b.email);
  if (!email) return { ok: false, code: 'INVALID_EMAIL' };
  if (typeof b.consent !== 'boolean') return { ok: false, code: 'INVALID_CONSENT' };
  const utm = {};
  for (const k of UTM_KEYS) if (typeof obj(b.utm)[k] === 'string' && UTM_SAFE.test(b.utm[k])) utm[k] = b.utm[k];
  return { ok: true, value: { email, lang: langOf(b.lang), consent: b.consent, utm: Object.keys(utm).length ? utm : null } };
}

export function validateQuizResult(body) {
  const b = obj(body);
  const email = emailOf(b.email);
  if (!email) return { ok: false, code: 'INVALID_EMAIL' };
  if (!QUIZ_OFFERS.includes(b.offer)) return { ok: false, code: 'INVALID_OFFER' };
  if (!QUIZ_NUMBERS.includes(b.number)) return { ok: false, code: 'INVALID_NUMBER' };
  return { ok: true, value: { email, lang: langOf(b.lang), offer: b.offer, number: b.number } };
}

/** @returns {{ action: 'send', step: number } | { action: 'wait' } | { action: 'stop', reason: string } | { action: 'done' }} */
export function quizRelanceDecision(lead, { now = new Date(), hasAccount = false, delaysHours = relanceDelaysHours({}) } = {}) {
  if (lead?.consent !== true) return { action: 'stop', reason: 'no_consent' };
  if (lead.unsubscribedAt) return { action: 'stop', reason: 'unsubscribed' };
  if (lead.relance?.stoppedAt) return { action: 'stop', reason: lead.relance.stopReason || 'stopped' };
  if (hasAccount) return { action: 'stop', reason: 'account_created' };
  const step = Number(lead.relance?.step) || 0;
  if (step >= QUIZ_RELANCE_MAX_STEP) return { action: 'done' };
  const from = lead.relance?.from ? new Date(lead.relance.from).getTime() : NaN;
  if (!Number.isFinite(from)) return { action: 'stop', reason: 'no_date' };
  const age = now.getTime() - from;
  if (age > QUIZ_RELANCE_MAX_AGE_DAYS * 24 * HOUR) return { action: 'stop', reason: 'too_old' };
  return age < delaysHours[step] * HOUR ? { action: 'wait' } : { action: 'send', step: step + 1 };
}

const frontBase = (env) => String(env.FRONTEND_URL || 'https://harx.ai').trim().replace(/\/+$/, '').replace(/\/auth$/, '');

/** Page NOMAD ouverte sur l'offre conseillée ; quiz pas terminé : le quiz. */
export function quizTargetUrl(lead, env = process.env) {
  const q = new URLSearchParams({
    ...(lead.offer ? { offre: lead.offer, pays: lead.number || 'FR' } : {}),
    lang: langOf(lead.lang),
    utm_source: 'quiz-nomad',
    utm_medium: 'email',
  });
  return `${frontBase(env)}/nomad${lead.offer ? '' : '/quiz'}?${q}`;
}

function mac(id, env) {
  const s = env.NOMAD_UNSUBSCRIBE_SECRET || env.JWT_SECRET;
  if (!s) throw new Error('No secret for unsubscribe links');
  return crypto.createHmac('sha256', `quiz-unsubscribe:${s}`).update(id).digest('base64url');
}
export const quizUnsubscribeToken = (id, env = process.env) => `${id}.${mac(String(id), env)}`;
export function verifyQuizUnsubscribeToken(token, env = process.env) {
  if (typeof token !== 'string' || token.length > 200) return null;
  const [id, m] = token.split('.');
  if (!m || !/^[a-f0-9]{24}$/i.test(id)) return null;
  const a = Buffer.from(m);
  const b = Buffer.from(mac(id, env));
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? id : null;
}
export const quizUnsubscribeUrl = (lead, env = process.env) =>
  `${publicApiBase(env)}/api/quiz/unsubscribe?t=${encodeURIComponent(quizUnsubscribeToken(lead._id, env))}&lang=${langOf(lead.lang)}`;
