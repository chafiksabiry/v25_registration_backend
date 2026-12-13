import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { buildClientSheet, loadStripeBilling, numberKind, numberStatus, moneyLabel } from '../services/adminClientSheet.js';

const cid = new mongoose.Types.ObjectId();
const planId = new mongoose.Types.ObjectId();

function fakeDb(data) {
  const col = (name) => ({
    findOne: async (q) => (data[name] || []).find((d) => Object.entries(q).every(([k, v]) => String(d[k]) === String(v))) || null,
    find: (q) => ({
      sort: () => ({ limit: () => ({ toArray: async () => (data[name] || []).filter((d) => Object.entries(q).every(([k, v]) => String(d[k]) === String(v))) }) }),
    }),
  });
  return { collection: col };
}

test('fiche client NOMAD : numéros, abonnement, crédit en argent, minutes reçues, Stripe', async () => {
  const db = fakeDb({
    companies: [{ _id: cid, name: 'Société' }],
    phonenumbers: [
      { companyId: cid, phoneNumber: '+33970000001', provider: 'twilio', status: 'active', billingStatus: 'active', features: { sms: true }, createdAt: new Date('2026-11-24') },
      { companyId: cid, phoneNumber: '+447700900001', provider: 'telnyx', status: 'pending', features: { sms: false }, createdAt: new Date('2026-12-10') },
    ],
    subscriptions: [{ companyId: String(cid), planId, status: 'active', stripeCustomerId: 'cus_X', currentPeriodEnd: new Date('2026-12-24'), createdAt: new Date() }],
    subscriptionplans: [{ _id: planId, name: 'NOMAD', price: 8.99, currency: 'eur', metadata: { callcenter_tier: 'nomad_solo' } }],
    minutescompanies: [{ companyId: cid, minutes: 67.4545, includedInboundMinutes: 11 }],
    tokenscompanies: [{ companyId: cid, tokens: 18250 }],
  });
  let asked = null;
  const sheet = await buildClientSheet(
    db,
    { user: { fullName: 'Client', email: 'c@x.com', phone: '+33612345678', signup: { lang: 'fr' } }, companyId: String(cid), nomadProfile: { country: 'France' } },
    { stripe: async (id) => { asked = id; return { name: 'Client', address: { line1: '10 rue X', city: 'Paris', postal_code: '75011', country: 'FR' }, paymentMethod: 'Visa •••• 4242 · exp. 08/28', customerUrl: 'u', invoices: [] }; } },
  );
  assert.equal(asked, 'cus_X');
  assert.equal(sheet.contact.language, 'Français');
  assert.equal(sheet.address.source, 'billing');
  assert.equal(sheet.address.country, 'France');
  assert.equal(sheet.numbers.length, 2);
  assert.deepEqual(sheet.numbers.map((n) => n.status), ['active', 'pending']);
  assert.equal(sheet.numbers[1].renewsAt, null);
  assert.equal(sheet.billing.offer, 'nomad');
  assert.equal(sheet.billing.priceLabel, '8,99 € TTC / mois');
  assert.equal(sheet.billing.paymentMethod, 'Visa •••• 4242 · exp. 08/28');
  assert.equal(sheet.balances.callCredit, '7,42 €');
  assert.equal(sheet.balances.includedInbound, '11 min sur 15');
});

test('fiche client sans société (REP) : coordonnées seulement, aucune erreur', async () => {
  const sheet = await buildClientSheet(fakeDb({}), { user: { fullName: 'Rep', email: 'r@x.com' }, companyId: null }, { stripe: async () => { throw new Error('ne doit pas être appelé'); } });
  assert.equal(sheet.contact.name, 'Rep');
  assert.deepEqual(sheet.numbers, []);
  assert.equal(sheet.billing, null);
  assert.equal(sheet.address, null);
});

test('Stripe : sans clé, rien n’est appelé ; erreur HTTP → null', async () => {
  assert.equal(await loadStripeBilling('cus_X', { key: '', fetchImpl: () => { throw new Error('appel interdit'); } }), null);
  assert.equal(await loadStripeBilling('cus_X', { key: 'sk_test_x', fetchImpl: async () => ({ ok: false, json: async () => ({}) }) }), null);
});

test('libellés : type de numéro, statut, montant', () => {
  assert.equal(numberKind('+33612345678'), 'mobile');
  assert.equal(numberKind('+33970000001'), 'national');
  assert.equal(numberStatus({ billingStatus: 'suspended', status: 'active' }), 'suspended');
  assert.equal(numberStatus({ billingStatus: 'terminated' }), 'released');
  assert.equal(moneyLabel(999, 'gbp'), '9,99 £');
});
