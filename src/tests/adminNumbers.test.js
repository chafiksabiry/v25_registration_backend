import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcile, routeOf, countryOf, isReleased, subscriptionLabel, numbersControl } from '../services/adminNumbers.js';

const T = (number, route = 'production') => ({ supplier: 'twilio', number, route, cost: 1 });
const L = (number, over = {}) => ({ number, supplier: 'twilio', connectedApp: false, client: { userId: 'u', name: 'X' }, billing: { label: '8,99 € / mois', paid: true, numbers: 1 }, lineStatus: null, ...over });
const sit = (twilio, lines, opts = {}) => reconcile({ suppliers: { twilio, telnyx: [] }, lines, ...opts }).map((i) => i.situations);

test('numéro conforme, orphelin, absent', () => {
  assert.deepEqual(sit([T('+1')], [L('+1')]), [[]]);
  assert.deepEqual(sit([T('+1')], []), [['orphan']]);
  assert.deepEqual(sit([], [L('+1')]), [['missing']]);
});
test('fournisseur illisible : aucun numéro déclaré absent', () => assert.deepEqual(sit(null, [L('+1')]), []));
test('impayé, ligne résiliée et mal dirigé se cumulent sur une seule ligne', () => {
  assert.deepEqual(sit([T('+1', 'none')], [L('+1', { billing: { paid: false }, lineStatus: 'canceled' })]), [['unpaid', 'line_canceled', 'misrouted']]);
});
test('numéros de service et application connectée ne sont pas des écarts', () => {
  assert.deepEqual(sit([T('+1', 'none'), T('+2')], [], { trials: ['+1'], senders: ['+2'] }), [[], []]);
  assert.deepEqual(sit([T('+1', 'none')], [L('+1', { connectedApp: true })]), [[]]);
  assert.deepEqual(sit([T('+1')], [L('+1')], { trials: ['+1'] }), [['shared']]);
});
test('en recette, un numéro de production n’est pas un écart', () => {
  assert.deepEqual(sit([T('+1'), T('+2', 'recette')], [L('+2')], { environment: 'recette' }), [[], []]);
});
test('en production, un numéro branché sur la recette n’est pas un écart', () => {
  const [item] = reconcile({ suppliers: { twilio: [T('+1', 'recette')], telnyx: [] }, lines: [] });
  assert.deepEqual([item.usage, item.situations], ['Numéro de recette', []]);
});
test('utilitaires', () => {
  assert.equal(routeOf('https://back-recette.up.railway.app/x'), 'recette');
  assert.equal(routeOf(''), 'none');
  assert.equal(countryOf('+14310000000'), 'CA');
  assert.equal(countryOf('+13500000000'), 'US');
  assert.equal(isReleased({ status: 'released' }), true);
  assert.equal(isReleased({ status: 'released', billingStatus: 'release_failed' }), false);
  assert.equal(subscriptionLabel({ items: { data: [{ quantity: 1, price: { unit_amount: 899, currency: 'eur', recurring: { interval: 'month' } } }] } }), '8,99 € / mois');
});
test('contrôle complet : lecture seule, coûts, cache et fournisseur en panne', async () => {
  const data = {
    phonenumbers: [{ phoneNumber: '+33100000001', provider: 'twilio', status: 'active', companyId: 'c1' }, { phoneNumber: '+33100000009', status: 'released', companyId: 'c1' }],
    subscriptions: [{ companyId: 'c1', status: 'active', stripeSubscriptionId: 'sub_1' }],
    companies: [{ _id: 'c1', name: 'Société', userId: 'u1' }],
  };
  const db = { collection: (n) => ({ find: () => ({ toArray: async () => data[n] }) }) };
  let telnyxDown = false;
  let calls = 0;
  const fetchImpl = async (url, opts) => {
    calls += 1;
    assert.equal(opts.method, undefined);
    const ok = (body) => ({ ok: true, status: 200, json: async () => body });
    if (url.includes('Accounts.json')) return ok({ accounts: [{ sid: 'A', status: 'active' }, { sid: 'B', status: 'suspended' }, { sid: 'C', status: 'closed' }] });
    if (url.includes('/Accounts/A/')) return ok({ incoming_phone_numbers: [{ phone_number: '+33100000001', voice_url: 'https://x-production.up.railway.app' }], next_page_uri: null });
    if (url.includes('/Accounts/B/')) return ok({ incoming_phone_numbers: [{ phone_number: '+33100000002', voice_url: '' }], next_page_uri: null });
    if (url.includes('pricing.twilio')) return ok({ price_unit: 'USD', phone_number_prices: [{ number_type: 'local', current_price: '1.35' }] });
    if (url.includes('telnyx.com')) return telnyxDown ? { ok: false, status: 500 } : ok(url.includes('available') ? { data: [] } : { data: [] });
    if (url.includes('stripe.com')) return ok({ status: 'active', items: { data: [{ price: { unit_amount: 899, currency: 'eur', recurring: { interval: 'month' } } }] } });
    throw new Error(url);
  };
  const env = { TWILIO_ACCOUNT_SID: 'A', TWILIO_AUTH_TOKEN: 't', TELNYX_API_KEY: 'k', STRIPE_SECRET_KEY: 's' };
  const first = await numbersControl(db, { env, fetchImpl, refresh: true });
  assert.deepEqual(first.items.map((i) => [i.number, i.situations, i.billing?.label]), [['+33100000002', ['orphan'], undefined], ['+33100000001', [], '8,99 € / mois']]);
  assert.equal(first.summary.monthlyCostUsd, 2.7);
  assert.equal(first.summary.orphanCostUsd, 1.35);
  const before = calls;
  await numbersControl(db, { env, fetchImpl });
  assert.equal(calls, before);
  telnyxDown = true;
  assert.deepEqual((await numbersControl(db, { env, fetchImpl, refresh: true })).summary.unreadable, ['Telnyx']);
});
