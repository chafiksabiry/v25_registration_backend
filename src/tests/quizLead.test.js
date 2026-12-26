import test from 'node:test';
import assert from 'node:assert/strict';
import { validateQuizStart, validateQuizResult, quizRelanceDecision, quizTargetUrl, quizUnsubscribeToken, verifyQuizUnsubscribeToken, QUIZ_LANGS, QUIZ_OFFERS } from '../utils/quizLead.js';
import { unsubscribeToken } from '../utils/appSignup.js';
import { quizEmail } from '../utils/quizMessages.js';
import { createQuizLeadService, buildQuizEmail, QuizLeadError } from '../services/quizLeadService.js';

const ENV = { JWT_SECRET: 'test-secret', PUBLIC_API_URL: 'https://reg.example.test', FRONTEND_URL: 'https://front.example.test' };
const ID = '64b7f0c2a1b2c3d4e5f60718';
const T0 = new Date('2026-12-26T10:00:00Z');
const H = 3600 * 1000;
const lead = (o = {}) => ({ _id: ID, email: 'a@example.com', lang: 'fr', offer: 'expat', number: 'FR', consent: true, unsubscribedAt: null, result: { sentCount: 0 }, relance: { step: 0, from: T0, stoppedAt: null }, ...o });

test('validation : e-mail, accord booléen, offre et numéro en liste fermée', () => {
  assert.deepEqual(validateQuizStart({ email: ' A@Example.com ', lang: 'fr-FR', consent: false, utm: { utm_source: 'instagram', utm_term: '<x>', autre: 'y' } }).value,
    { email: 'a@example.com', lang: 'fr', consent: false, utm: { utm_source: 'instagram' } });
  assert.equal(validateQuizStart({ email: 'nope', consent: true }).code, 'INVALID_EMAIL');
  assert.equal(validateQuizStart({ email: 'a@b.co' }).code, 'INVALID_CONSENT');
  assert.equal(validateQuizStart({ email: { $ne: null }, consent: true }).code, 'INVALID_EMAIL');
  assert.equal(validateQuizStart({ email: 'a@b.co', consent: true, lang: 'de' }).value.lang, 'en');
  assert.equal(validateQuizResult({ email: 'a@b.co', offer: 'cloud', number: 'FR' }).code, 'INVALID_OFFER');
  assert.equal(validateQuizResult({ email: 'a@b.co', offer: 'nomad', number: 'MA' }).code, 'INVALID_NUMBER');
});

test('relances : jamais sans accord, après désabonnement ou compte créé ; J+1 puis J+3, puis fin', () => {
  const at = (h) => new Date(T0.getTime() + h * H);
  assert.equal(quizRelanceDecision(lead({ consent: false }), { now: at(30) }).reason, 'no_consent');
  assert.equal(quizRelanceDecision(lead({ unsubscribedAt: T0 }), { now: at(30) }).reason, 'unsubscribed');
  assert.equal(quizRelanceDecision(lead(), { now: at(30), hasAccount: true }).reason, 'account_created');
  assert.equal(quizRelanceDecision(lead(), { now: at(23) }).action, 'wait');
  assert.deepEqual(quizRelanceDecision(lead(), { now: at(24) }), { action: 'send', step: 1 });
  assert.equal(quizRelanceDecision(lead({ relance: { step: 1, from: T0 } }), { now: at(71) }).action, 'wait');
  assert.deepEqual(quizRelanceDecision(lead({ relance: { step: 1, from: T0 } }), { now: at(72) }), { action: 'send', step: 2 });
  assert.equal(quizRelanceDecision(lead({ relance: { step: 2, from: T0 } }), { now: at(100) }).action, 'done');
  assert.equal(quizRelanceDecision(lead(), { now: at(24 * 15) }).reason, 'too_old');
});

test('liens : offre conseillée, quiz si pas terminé ; jeton de désabonnement propre au quiz', () => {
  assert.equal(quizTargetUrl(lead(), ENV), 'https://front.example.test/nomad?offre=expat&pays=FR&lang=fr&utm_source=quiz-nomad&utm_medium=email');
  assert.match(quizTargetUrl(lead({ offer: null }), ENV), /\/nomad\/quiz\?lang=fr/);
  assert.equal(verifyQuizUnsubscribeToken(quizUnsubscribeToken(ID, ENV), ENV), ID);
  assert.equal(verifyQuizUnsubscribeToken(unsubscribeToken(ID, ENV), ENV), null);
});

test('e-mails : 4 langues, 2 offres, aucun prix ; désabonnement seulement avec accord', () => {
  for (const lang of QUIZ_LANGS) for (const offer of [...QUIZ_OFFERS, null]) for (const kind of ['result', 'relance1', 'relance2']) {
    const m = quizEmail({ kind, lang, offer, url: 'https://x.test/?a=1&b=2', unsubscribeUrl: 'https://u.test/' });
    assert.ok(m.subject && m.html.includes('https://x.test/?a=1&amp;b=2') && m.html.includes('https://u.test/'));
    assert.doesNotMatch(m.html + m.text, /undefined|[€£]|\$\d/);
  }
  assert.ok(buildQuizEmail(lead(), 'result', ENV).headers['List-Unsubscribe']);
  assert.equal(buildQuizEmail(lead({ consent: false }), 'result', ENV).headers, undefined);
});

test('service : e-mail du résultat, échec rendu réessayable, réponse identique', async () => {
  const sent = []; const ups = [];
  const mk = (o = {}) => createQuizLeadService({ now: () => T0, env: ENV, log: () => {}, upsert: async (e, u) => ups.push([e, u]), update: async (f, u) => { ups.push([f, u]); return {}; }, claim: async () => lead(), sendEmail: async (m) => sent.push(m), ...o });
  await assert.rejects(mk().start({ email: 'x', consent: true }), QuizLeadError);
  await mk().start({ email: 'a@example.com', consent: false });
  assert.equal(ups.length, 1);
  const r = await mk().complete({ email: 'a@example.com', offer: 'expat', number: 'FR', lang: 'fr' });
  assert.equal(await r.background, true);
  assert.equal(sent[0].to, 'a@example.com');
  const none = await mk({ claim: async () => null }).complete({ email: 'b@example.com', offer: 'nomad', number: 'US' });
  assert.deepEqual(none.response, r.response);
  assert.equal(await none.background, false);
  ups.length = 0;
  assert.equal(await (await mk({ sendEmail: async () => { throw new Error('x'); } }).complete({ email: 'a@example.com', offer: 'expat', number: 'FR' })).background, false);
  assert.equal(ups.at(-1)[1].$inc['result.sentCount'], -1);
});

test('service : relances simulées par défaut, envoyées si NOMAD_RELANCE_DRY_RUN=false, arrêt si compte créé', async () => {
  const later = new Date(T0.getTime() + 25 * H);
  const mk = (env, over = {}) => { const sent = []; const s = createQuizLeadService({ now: () => later, env: { ...ENV, ...env }, log: () => {}, update: async () => ({}), claim: async () => lead(), candidates: async () => [lead()], hasAccount: async () => false, sendEmail: async (m) => sent.push(m), ...over }); return { s, sent }; };
  const a = mk({}); assert.equal((await a.s.runRelances()).simulated, 1); assert.equal(a.sent.length, 0);
  const b = mk({ NOMAD_RELANCE_DRY_RUN: 'false' }); assert.equal((await b.s.runRelances()).sent, 1); assert.equal(b.sent.length, 1);
  const c = mk({ NOMAD_RELANCE_DRY_RUN: 'false' }, { hasAccount: async () => true }); assert.equal((await c.s.runRelances()).stopped, 1); assert.equal(c.sent.length, 0);
});
