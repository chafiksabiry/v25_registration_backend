import test from 'node:test';
import assert from 'node:assert/strict';
import { followupRow, listSignupFollowup, offerOf } from '../services/adminSignupFollowup.js';

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse('2026-12-13T12:00:00Z');
const d = (daysAgo) => new Date(NOW - daysAgo * DAY);

const dorra = { _id: 'u1', fullName: 'Dorra', email: 'd@x.test', typeUser: 'company', signup: { offer: 'nomad' },
  journey: { account_created: d(10), email_verified: d(10) } };
const fini = { _id: 'u2', fullName: 'Fini', email: 'f@x.test', typeUser: 'company', signup: { offer: 'nomad' },
  journey: Object.fromEntries(['account_created','email_verified','phone_verified','offer_chosen','number_chosen','payment_succeeded','onboarding_finished'].map((k) => [k, d(2)])),
  appSignup: { relance: { step: 2, lastSentAt: d(3) } } };
const coupe = { _id: 'u3', fullName: 'Coupé', email: 'c@x.test', typeUser: 'company', signup: { offer: 'cloud' }, disabled: true,
  journey: { account_created: d(1) } };
const relance = { _id: 'u4', fullName: 'Relancé', email: 'r@x.test', typeUser: 'company', signup: { offer: 'taas' },
  journey: { account_created: d(3), email_verified: d(3) }, appSignup: { relance: { step: 1, lastSentAt: d(1) } } };
const ancien = { _id: 'u5', fullName: 'Ancien', email: 'a@x.test', typeUser: 'rep' };

function fakeDb(rows) {
  return { collection: () => ({ find: (f) => {
    let r = rows.filter((u) => u.journey?.account_created && u.typeUser !== 'admin');
    const cur = { sort: () => cur, limit: () => cur, toArray: async () => r };
    return cur;
  } }) };
}

test('offre : agent = rep, sinon offre d’inscription', () => {
  assert.equal(offerOf({ typeUser: 'rep', signup: { offer: 'nomad' } }), 'rep');
  assert.equal(offerOf({ typeUser: 'company', signup: { offer: 'nomad' } }), 'nomad');
  assert.equal(offerOf({ typeUser: 'company' }), null);
});

test('cas Dorra : e-mail vérifié, étape à faire = téléphone vérifié, en cours', () => {
  const r = followupRow(dorra, NOW);
  assert.equal(r.lastStep, 'email_verified');
  assert.equal(r.nextStep, 'phone_verified');
  assert.equal(r.state, 'active');
  assert.equal(r.reminders.count, 0);
});

test('inscription finie, compte désactivé, compte sans suivi', () => {
  assert.equal(followupRow(fini, NOW).state, 'finished');
  assert.equal(followupRow(coupe, NOW).state, 'stopped');
  assert.equal(followupRow(ancien, NOW), null);
});

test('liste : tri, filtre par offre, résumé', async () => {
  const db = fakeDb([dorra, fini, coupe, relance, ancien]);
  const all = await listSignupFollowup(db, { now: NOW });
  assert.deepEqual(all.items.map((r) => r.name), ['Dorra', 'Relancé', 'Coupé', 'Fini']);
  assert.equal(all.summary.open, 2);
  assert.equal(all.summary.stuck7Days, 1);
  assert.equal(all.summary.sent7Days, 2);
  assert.equal(all.summary.finishedAfter30Days, 1);
  assert.ok(!('_blockedMs' in all.items[0]));
  const nomad = await listSignupFollowup(db, { offer: 'nomad', now: NOW });
  assert.deepEqual(nomad.items.map((r) => r.name), ['Dorra', 'Fini']);
});
