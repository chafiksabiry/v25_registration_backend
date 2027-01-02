import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import User from '../models/User.js';
import { getClientIp } from '../utils/ipHelper.js';
import { isClaimableAppSignup } from '../utils/appSignup.js';
import { pickSignup } from '../utils/signupJourney.js';
import { pickSignupFields } from '../utils/signupFields.js';
import { nomadActivationEmail, nomadSms } from '../utils/nomadActivationMessages.js';
import { stampJourney } from './signupJourney.js';
import { sendAppEmail } from './brevoMail.js';

/**
 * Compte NOMAD / EXPAT ouvert avec un e-mail seul (maquette validée par le fondateur le 02/01/2027), puis activation après le paiement :
 * e-mail confirmé, premier mot de passe, téléphone facultatif. Le document et l'état d'activation sont dans v25_comporchestrator_back.
 *
 * Drapeau : NOMAD_ACTIVATION_AFTER_PAYMENT=true (absent : inscription par e-mail seul fermée, 404 NOT_ENABLED).
 *
 * Sécurité :
 *  - l'e-mail n'est pas prouvé à la création : la session ne dure que 24 h et ne permet ni de choisir un mot de passe, ni de marquer le
 *    compte vérifié (authService.verifyAccount / changePassword le refusent) tant que le code e-mail n'est pas saisi ;
 *  - un e-mail déjà connu n'ouvre JAMAIS de session : lien envoyé dans la boîte (compte sans mot de passe) ou 409 ACCOUNT_EXISTS ;
 *  - codes : seule l'empreinte est gardée, 10 minutes, 5 essais, un envoi par minute.
 */
export const LINK_PURPOSE = 'nomad-activation';
export const UNPROVEN_SESSION = '24h';
const MIN = 60 * 1000;
const CODE_TTL_MS = 10 * MIN;
const RESEND_MS = MIN;
const LINK_RESEND_MS = 10 * MIN;
const MAX_ATTEMPTS = 5;
const MAX_SMS_PER_DAY = 5;
const EMAIL_RE = /^[^\s@<>"']{1,64}@[^\s@<>"']+\.[^\s@<>"'.]{2,}$/;

export class QuickSignupError extends Error {
  constructor(status, code) { super(code); this.statusCode = status; this.code = code; }
}
const fail = (status, code) => { throw new QuickSignupError(status, code); };
const clean = (v) => String(typeof v === 'string' ? v : '').trim().toLowerCase();
const validPassword = (p) => typeof p === 'string' && p.length >= 8 && p.length <= 128 && /[A-Za-z]/.test(p) && /[0-9]/.test(p);
const on = (v) => String(v ?? '').trim().toLowerCase() === 'true';
const time = (v) => (v ? new Date(v).getTime() : 0);

const defaultDeps = () => ({
  env: process.env,
  now: () => new Date(),
  findByEmail: (email) => User.findOne({ email }),
  findById: (id) => (mongoose.Types.ObjectId.isValid(String(id || '')) ? User.findById(id) : null),
  create: (doc) => new User(doc).save(),
  sendEmail: (mail) => sendAppEmail(mail),
  sendSms: async (to, body) => {
    const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: token, TWILIO_PHONE_NUMBER: from } = process.env;
    if (!sid || !token || !from) throw new Error('SMS non configuré');
    await (await import('twilio')).default(sid, token).messages.create({ to, from, body });
  },
  stamp: stampJourney,
  warn: (...a) => console.warn('[nomad-signup]', ...a),
});

export function createNomadQuickSignupService(overrides = {}) {
  const d = { ...defaultDeps(), ...overrides };
  const ms = () => d.now().getTime();
  const hash = (user, kind, code) => crypto.createHmac('sha256', `${d.env.JWT_SECRET}:${kind}`).update(`${user._id}:${code}`).digest('hex');
  const langOf = (user) => user.signup?.lang || 'en';

  /** Même contenu que authService.generateToken ; durée limitée tant que l'e-mail n'est pas prouvé. */
  function session(user) {
    const token = jwt.sign({
      userId: user._id, email: user.email, fullName: user.fullName, typeUser: user.typeUser, isVerified: user.isVerified,
      mustChangePassword: false, employerCompanyId: null,
    }, d.env.JWT_SECRET, user.isVerified ? {} : { expiresIn: UNPROVEN_SESSION });
    return { token, userId: String(user._id), email: user.email, emailVerified: Boolean(user.isVerified), passwordPending: Boolean(user.passwordPending) };
  }

  async function sendResumeLink(user) {
    const base = String(d.env.NOMAD_ACTIVATION_PORTAL_URL || '').replace(/\/$/, '');
    if (!base) { d.warn('NOMAD_ACTIVATION_PORTAL_URL absent : lien de reprise non envoyé'); return false; }
    if (ms() - time(user.nomadActivation?.linkSentAt) < LINK_RESEND_MS) return false;
    const token = jwt.sign({ purpose: LINK_PURPOSE, sub: String(user._id), em: user.email }, d.env.JWT_SECRET, { expiresIn: '7d' });
    await d.sendEmail({ to: user.email, ...nomadActivationEmail('resume', langOf(user), { url: `${base}/activer#${token}` }) });
    user.nomadActivation = { ...plain(user.nomadActivation), linkSentAt: d.now() };
    await user.save();
    return true;
  }
  const plain = (v) => (v?.toObject ? v.toObject() : { ...(v || {}) });

  async function pendingUser(userId) {
    const user = await d.findById(userId);
    if (!user) fail(404, 'USER_NOT_FOUND');
    if (user.disabled === true) fail(403, 'ACCOUNT_DISABLED');
    return user;
  }
  /** Ouvre un code (e-mail ou SMS) : jamais deux en moins d'une minute. */
  function openCode(user, kind, target) {
    const act = plain(user.nomadActivation);
    const prev = act[kind];
    const wait = RESEND_MS - (ms() - time(prev?.sentAt));
    if (wait > 0) { const e = new QuickSignupError(429, 'CODE_TOO_SOON'); e.retryAfter = Math.ceil(wait / 1000); throw e; }
    const code = String(crypto.randomInt(100000, 1000000));
    user.nomadActivation = { ...act, [kind]: { target, hash: hash(user, kind, code), expiresAt: new Date(ms() + CODE_TTL_MS), attempts: 0, sentAt: d.now() } };
    return code;
  }
  /** Vérifie un code ; renvoie la cible confirmée. L'essai est compté AVANT la réponse. */
  async function checkCode(user, kind, code) {
    const act = plain(user.nomadActivation);
    const c = act[kind];
    if (!c?.hash || time(c.expiresAt) <= ms()) fail(400, 'CODE_EXPIRED');
    if (c.attempts >= MAX_ATTEMPTS) fail(429, 'TOO_MANY_ATTEMPTS');
    const a = Buffer.from(hash(user, kind, String(code ?? '').trim()));
    const b = Buffer.from(c.hash);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      user.nomadActivation = { ...act, [kind]: { ...c, attempts: c.attempts + 1 } };
      await user.save();
      fail(400, 'CODE_INVALID');
    }
    user.nomadActivation = { ...act, [kind]: undefined };
    return c.target;
  }

  return {
    async signup(body, req) {
      if (!on(d.env.NOMAD_ACTIVATION_AFTER_PAYMENT)) fail(404, 'NOT_ENABLED');
      const email = clean(body?.email);
      if (!EMAIL_RE.test(email) || email.length > 200) fail(400, 'INVALID_EMAIL');
      if (body?.termsAccepted !== true) fail(400, 'TERMS_REQUIRED');
      const now = d.now();
      const existing = await d.findByEmail(email);
      if (existing) {
        if (existing.disabled === true) fail(409, 'ACCOUNT_EXISTS');
        if (isClaimableAppSignup(existing)) {
          // Compte ouvert dans l'app, jamais activé : repris ici comme par l'inscription web. Le prénom saisi dans l'app n'est pas montré.
          Object.assign(existing, { passwordPending: true, emailOnly: true, fullName: undefined, termsAcceptedAt: now });
          existing.appSignup.pending = false;
          existing.appSignup.claimedAt = now;
          await existing.save();
          return { ...session(existing), created: false };
        }
        if (existing.passwordPending !== true) fail(409, 'ACCOUNT_EXISTS');
        try { await sendResumeLink(existing); } catch (err) { d.warn('lien de reprise non envoyé :', err?.message); fail(502, 'EMAIL_SEND_FAILED'); }
        fail(409, 'RESUME_LINK_SENT');
      }
      const { attribution } = pickSignupFields(body);
      let user;
      try {
        user = await d.create({
          email,
          emailOnly: true,
          passwordPending: true,
          // Jamais communiqué : le client choisit le sien à l'activation.
          password: crypto.randomBytes(32).toString('hex'),
          typeUser: 'call-center',
          isVerified: false,
          termsAcceptedAt: now,
          signup: pickSignup({ ...(body?.signup || {}), entry: '/nomad/inscription' }, { now }),
          ...(attribution ? { attribution } : {}),
          journey: { account_created: now },
          ipHistory: [{ ip: req ? getClientIp(req) : null, action: 'register' }],
        });
      } catch (err) {
        if (err?.code === 11000) fail(409, 'ACCOUNT_EXISTS'); // deux demandes simultanées
        throw err;
      }
      return { ...session(user), created: true };
    },

    /** Lien reçu par e-mail : la boîte est prouvée. N'ouvre une session que si aucun mot de passe n'a encore été choisi. */
    async resume(token) {
      let p;
      try { p = jwt.verify(String(token || ''), d.env.JWT_SECRET); } catch { fail(400, 'LINK_INVALID'); }
      if (p?.purpose !== LINK_PURPOSE || !p.sub) fail(400, 'LINK_INVALID');
      const user = await d.findById(p.sub);
      if (!user || clean(user.email) !== clean(p.em)) fail(400, 'LINK_INVALID');
      if (user.disabled === true) fail(403, 'ACCOUNT_DISABLED');
      if (user.passwordPending !== true) fail(409, 'LOGIN_REQUIRED');
      if (!user.isVerified) {
        user.isVerified = true;
        await user.save();
        await d.stamp(user._id, 'email_verified');
      }
      return session(user);
    },

    /** Code envoyé à l'e-mail du compte, ou à l'adresse corrigée si la première était mal écrite (seulement avant confirmation). */
    async sendEmailCode(userId, body = {}) {
      const user = await pendingUser(userId);
      if (user.isVerified) return { alreadyVerified: true };
      const target = body?.email === undefined ? user.email : clean(body.email);
      if (!EMAIL_RE.test(target)) fail(400, 'INVALID_EMAIL');
      if (target !== user.email && await d.findByEmail(target)) fail(409, 'ACCOUNT_EXISTS');
      const code = openCode(user, 'email', target);
      await user.save();
      try { await d.sendEmail({ to: target, ...nomadActivationEmail('code', langOf(user), { code }) }); } catch (err) {
        d.warn('code e-mail non envoyé :', err?.message);
        user.nomadActivation = { ...plain(user.nomadActivation), email: undefined };
        await user.save();
        fail(502, 'EMAIL_SEND_FAILED');
      }
      return { sent: true };
    },
    async confirmEmail(userId, code) {
      const user = await pendingUser(userId);
      if (user.isVerified) return session(user);
      const target = await checkCode(user, 'email', code);
      if (target !== user.email) {
        if (await d.findByEmail(target)) fail(409, 'ACCOUNT_EXISTS');
        user.email = target;
      }
      user.isVerified = true;
      await user.save();
      await d.stamp(user._id, 'email_verified');
      return session(user);
    },

    /** Premier mot de passe : une seule fois, e-mail confirmé. Ensuite : « mot de passe oublié » ou les réglages du compte. */
    async setFirstPassword(userId, password) {
      const user = await pendingUser(userId);
      if (user.passwordPending !== true) fail(409, 'PASSWORD_ALREADY_SET');
      if (!user.isVerified) fail(403, 'EMAIL_NOT_VERIFIED');
      if (!validPassword(password)) fail(400, 'PASSWORD_WEAK');
      user.password = password; // haché par le hook pre('save')
      user.passwordPending = false;
      await user.save();
      return session(user);
    },

    async sendPhoneCode(userId, phone) {
      const user = await pendingUser(userId);
      const target = `+${String(phone || '').replace(/^\s*00/, '').replace(/\D/g, '')}`;
      if (!/^\s*(\+|00)/.test(String(phone || '')) || !/^\+[1-9]\d{7,14}$/.test(target)) fail(400, 'INVALID_PHONE');
      const act = plain(user.nomadActivation);
      const recent = (act.smsAt || []).filter((t) => ms() - time(t) < 24 * 60 * MIN);
      if (recent.length >= MAX_SMS_PER_DAY) fail(429, 'TOO_MANY_SMS');
      const code = openCode(user, 'phone', target);
      user.nomadActivation = { ...plain(user.nomadActivation), smsAt: [...recent, d.now()] };
      await user.save();
      try { await d.sendSms(target, nomadSms(code, langOf(user))); } catch (err) {
        d.warn('SMS non envoyé :', err?.code || err?.message);
        user.nomadActivation = { ...plain(user.nomadActivation), phone: undefined };
        await user.save();
        fail(502, 'SMS_SEND_FAILED');
      }
      return { sent: true };
    },
    async confirmPhone(userId, code) {
      const user = await pendingUser(userId);
      user.phone = await checkCode(user, 'phone', code);
      user.phoneVerifiedAt = d.now();
      await user.save();
      await d.stamp(user._id, 'phone_verified');
      return { phoneVerified: true };
    },
  };
}
export const nomadQuickSignupService = createNomadQuickSignupService();
