// Compte NOMAD ouvert avec un e-mail seul, puis activation (services/nomadQuickSignupService.js). Sans base, sans envoi réel.
import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import { createNomadQuickSignupService } from '../services/nomadQuickSignupService.js';
import { nomadActivationEmail } from '../utils/nomadActivationMessages.js';

const KEY = 'secret-test';
function world(env = {}) {
  const w = { clock: new Date('2027-01-02T10:00:00Z'), users: [], mails: [], sms: [], stamps: [] };
  const add = async (doc) => { const u = new User(doc); await u.validate(); u.save = async () => { await u.validate(); return u; }; w.users.push(u); return u; };
  w.add = add;
  w.svc = createNomadQuickSignupService({
    env: { NOMAD_ACTIVATION_AFTER_PAYMENT: 'true', NOMAD_ACTIVATION_PORTAL_URL: 'https://portail.exemple', JWT_SECRET: KEY, ...env },
    now: () => w.clock, findByEmail: async (e) => w.users.find((u) => u.email === e) || null, findById: async (id) => w.users.find((u) => String(u._id) === String(id)) || null,
    create: add, sendEmail: async (m) => { w.mails.push(m); }, sendSms: async (to, body) => { w.sms.push({ to, body }); }, stamp: async (id, m) => { w.stamps.push(m); }, warn() {},
  });
  w.later = (min) => { w.clock = new Date(w.clock.getTime() + min * 60000); };
  w.code = () => /\b(\d{6})\b/.exec(w.mails.at(-1).text)[1];
  return w;
}
const body = (o = {}) => ({ email: ' Client@Exemple.test ', termsAccepted: true, signup: { lang: 'es', entry: '/cloud/receptionist/inscription', offer: 'cloud' }, isVerified: true, typeUser: 'admin', ...o });
const refused = (p, code) => assert.rejects(p, (e) => { assert.equal(e.code, code); return true; });

test('inscription : e-mail seul, session de 24 h, offre NOMAD imposée, rien d’autre repris du navigateur', async () => {
  const w = world();
  const s = await w.svc.signup(body());
  const t = jwt.verify(s.token, KEY);
  assert.equal(t.exp - t.iat, 24 * 3600);
  const u = w.users[0];
  assert.deepEqual([u.email, u.isVerified, u.passwordPending, u.typeUser, u.fullName, u.signup.offer, u.signup.lang], ['client@exemple.test', false, true, 'call-center', undefined, 'nomad', 'es']);
  assert.equal(w.mails.length, 0);
});

test('refus : drapeau absent, e-mail invalide, conditions, compte existant', async () => {
  await refused(world({ NOMAD_ACTIVATION_AFTER_PAYMENT: '' }).svc.signup(body()), 'NOT_ENABLED');
  const w = world();
  await refused(w.svc.signup(body({ email: 'nope' })), 'INVALID_EMAIL');
  await refused(w.svc.signup(body({ termsAccepted: 'oui' })), 'TERMS_REQUIRED');
  await w.add({ email: 'client@exemple.test', fullName: 'X', password: 'abcdefg1' });
  await refused(w.svc.signup(body()), 'ACCOUNT_EXISTS');
});

test('même e-mail sans mot de passe : jamais de session, un lien dans la boîte (un toutes les 10 minutes), qui la prouve', async () => {
  const w = world();
  await w.svc.signup(body());
  await refused(w.svc.signup(body()), 'RESUME_LINK_SENT');
  await refused(w.svc.signup(body()), 'RESUME_LINK_SENT');
  assert.equal(w.mails.length, 1);
  const token = /activer#(\S+)/.exec(w.mails[0].text)[1];
  const s = await w.svc.resume(token);
  assert.equal(s.emailVerified, true);
  assert.equal(jwt.verify(s.token, KEY).exp, undefined);
  await w.svc.setFirstPassword(w.users[0]._id, 'motdepasse1');
  await refused(w.svc.resume(token), 'LOGIN_REQUIRED');
  await refused(w.svc.resume(s.token), 'LINK_INVALID');
  await refused(w.svc.resume('x'), 'LINK_INVALID');
});

test('e-mail : code faux compté, 5 essais, expiration, attente d’une minute ; mot de passe seulement ensuite', async () => {
  const w = world(); const { userId } = await w.svc.signup(body());
  await refused(w.svc.setFirstPassword(userId, 'motdepasse1'), 'EMAIL_NOT_VERIFIED');
  await w.svc.sendEmailCode(userId);
  await refused(w.svc.sendEmailCode(userId), 'CODE_TOO_SOON');
  const good = w.code();
  const bad = good === '111111' ? '222222' : '111111';
  for (let i = 0; i < 5; i++) await refused(w.svc.confirmEmail(userId, bad), 'CODE_INVALID');
  await refused(w.svc.confirmEmail(userId, good), 'TOO_MANY_ATTEMPTS');
  w.later(2); await w.svc.sendEmailCode(userId); const second = w.code();
  w.later(11); await refused(w.svc.confirmEmail(userId, second), 'CODE_EXPIRED');
  await w.svc.sendEmailCode(userId);
  assert.equal((await w.svc.confirmEmail(userId, w.code())).emailVerified, true);
  await refused(w.svc.setFirstPassword(userId, 'court'), 'PASSWORD_WEAK');
  assert.equal((await w.svc.setFirstPassword(userId, 'motdepasse1')).passwordPending, false);
  await refused(w.svc.setFirstPassword(userId, 'autremotde1'), 'PASSWORD_ALREADY_SET');
  assert.deepEqual(w.stamps, ['email_verified']);
});

test('e-mail mal écrit : corrigé, et seulement après le code reçu à la nouvelle adresse', async () => {
  const w = world(); const { userId } = await w.svc.signup(body());
  await w.add({ email: 'pris@exemple.test', fullName: 'X', password: 'abcdefg1' });
  await refused(w.svc.sendEmailCode(userId, { email: 'pris@exemple.test' }), 'ACCOUNT_EXISTS');
  await w.svc.sendEmailCode(userId, { email: 'bon@exemple.test' });
  assert.equal(w.mails.at(-1).to, 'bon@exemple.test');
  assert.equal(w.users[0].email, 'client@exemple.test');
  assert.equal((await w.svc.confirmEmail(userId, w.code())).email, 'bon@exemple.test');
});

test('téléphone facultatif : international seulement, 5 SMS par jour, date de vérification posée', async () => {
  const w = world(); const { userId } = await w.svc.signup(body());
  await refused(w.svc.sendPhoneCode(userId, '0612345678'), 'INVALID_PHONE');
  for (let i = 0; i < 5; i++) { await w.svc.sendPhoneCode(userId, '+33 6 12 34 56 78'); w.later(2); }
  await refused(w.svc.sendPhoneCode(userId, '+33612345678'), 'TOO_MANY_SMS');
  await w.svc.confirmPhone(userId, /\d{6}/.exec(w.sms.at(-1).body)[0]);
  assert.deepEqual([w.users[0].phone, w.users[0].phoneVerifiedAt], ['+33612345678', w.clock]);
});

test('compte de l’app jamais activé : repris sans montrer le prénom ; compte désactivé : refusé', async () => {
  const w = world();
  await w.add({ email: 'client@exemple.test', fullName: 'Prénom', password: 'x', appSignup: { source: 'ios-app', pending: true } });
  const s = await w.svc.signup(body());
  assert.equal(jwt.verify(s.token, KEY).fullName, undefined);
  w.users[0].disabled = true;
  await refused(w.svc.signup(body()), 'ACCOUNT_EXISTS');
  await refused(w.svc.sendEmailCode(w.users[0]._id), 'ACCOUNT_DISABLED');
});

test('modèle : nom toujours exigé pour les autres comptes ; e-mails dans la langue du client', async () => {
  await assert.rejects(new User({ email: 'a@b.co', password: 'x' }).validate());
  assert.match(nomadActivationEmail('code', 'ar', { code: '123456' }).html, /dir="rtl"/);
  assert.equal(nomadActivationEmail('code', 'de', { code: '1' }).subject, 'Your HARX code');
});
