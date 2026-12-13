import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { chargedMinutes, fetchTwilioCost, fetchTelnyxCost, providerCosts, listAdminCalls, costLabel } from '../services/adminCallLog.js';

const SID1 = 'CA' + '1'.repeat(32);
const SID2 = 'CA' + '2'.repeat(32);

function fakeDb(data) {
  const match = (doc, f) => {
    if (!f || !Object.keys(f).length) return true;
    return Object.entries(f).every(([k, v]) => {
      if (k === '$and') return v.every((x) => match(doc, x));
      if (k === '$or') return v.some((x) => match(doc, x));
      const val = k.split('.').reduce((o, p) => (o == null ? o : o[p]), doc);
      if (v && typeof v === 'object' && !(v instanceof mongoose.Types.ObjectId)) {
        if ('$in' in v) return v.$in.some((x) => String(x) === String(val));
        if ('$nin' in v) return !v.$nin.some((x) => String(x) === String(val));
        if ('$ne' in v) return val !== v.$ne;
        if ('$gte' in v) return val >= v.$gte;
        if ('$regex' in v) return new RegExp(v.$regex, v.$options).test(String(val ?? ''));
      }
      return String(val) === String(v);
    });
  };
  return {
    writes: [],
    collection(name) {
      const rows = data[name] || [];
      const self = this;
      return {
        find: (f) => { let r = rows.filter((d) => match(d, f)); const cur = { sort: () => cur, limit: (n) => { r = r.slice(0, n); return cur; }, toArray: async () => r }; return cur; },
        findOne: async (f) => rows.find((d) => match(d, f)) || null,
        countDocuments: async (f) => rows.filter((d) => match(d, f)).length,
        updateOne: async (f, u) => { self.writes.push({ name, f, u }); },
      };
    },
  };
}

test('minutes décomptées : seulement si le SID a été débité, minute entamée, facteur tracé', () => {
  const chargedSids = new Set([SID1]);
  const factors = new Map([[SID1, 2]]);
  assert.equal(chargedMinutes({ sid: SID1, duration: 61 }, { chargedSids, factors }), 4);
  assert.equal(chargedMinutes({ sid: SID2, duration: 61 }, { chargedSids, factors }), null);
});

test('coût Twilio : jambe principale + jambes enfants, prix en valeur absolue', async () => {
  const fetchImpl = async (url) => ({
    status: 200, ok: true,
    json: async () => (url.includes('ParentCallSid')
      ? { calls: [{ price: '-0.0040', price_unit: 'USD' }] }
      : { price: '-0.0085', price_unit: 'USD', status: 'completed' }),
  });
  const cost = await fetchTwilioCost(SID1, { accounts: ['ACmain'], auth: { header: 'Basic x' }, fetchImpl });
  assert.deepEqual(cost, { amount: 0.0125, currency: 'USD', legs: 2, source: 'twilio' });
  assert.equal(costLabel(cost), '0,0125 $');
});

test('coût Twilio : prix pas encore publié → null (pas de mise en cache)', async () => {
  const fetchImpl = async (url) => ({ status: 200, ok: true, json: async () => (url.includes('ParentCallSid') ? { calls: [] } : { price: null, status: 'completed' }) });
  assert.equal(await fetchTwilioCost(SID1, { accounts: ['ACmain'], auth: { header: 'x' }, fetchImpl }), null);
});

test('coût Twilio : appel d’un sous-compte trouvé après un 404 sur le compte principal', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    if (url.includes('/ACmain/')) return { status: 404, ok: false };
    return { status: 200, ok: true, json: async () => (url.includes('ParentCallSid') ? { calls: [] } : { price: '-0.02', price_unit: 'USD', status: 'completed' }) };
  };
  const cost = await fetchTwilioCost(SID1, { accounts: ['ACmain', 'ACsub'], auth: { header: 'x' }, fetchImpl });
  assert.equal(cost.amount, 0.02);
  assert.ok(seen.some((u) => u.includes('/ACsub/')));
});

test('coûts fournisseur : cache d’abord, opérateur inconnu non lu, sans identifiants → raison explicite', async () => {
  const db = fakeDb({ call_provider_costs: [{ sid: SID1, amount: 0.01, currency: 'USD', legs: 1 }] });
  const calls = [{ sid: SID1, provider: 'twilio' }, { sid: 'q-1', provider: 'qalqul' }, { sid: SID2, provider: 'twilio' }, { sid: 'v3:abc', provider: 'telnyx' }];
  const out = await providerCosts(db, calls, { env: {}, fetchImpl: async () => { throw new Error('ne doit pas appeler'); } });
  assert.equal(out.get(SID1).amount, 0.01);
  assert.equal(out.get('q-1').reason, 'provider_not_supported');
  assert.equal(out.get('v3:abc').reason, 'no_credentials');
  assert.equal(out.get(SID2).reason, 'no_credentials');
});

test('liste : ID appel, client (nom + IDs), décompté HARX et coût fournisseur côte à côte', async () => {
  const company = new mongoose.Types.ObjectId();
  const owner = new mongoose.Types.ObjectId();
  const db = fakeDb({
    calls: [
      { sid: SID1, direction: 'inbound', from: '+33612345678', to: '+33939035000', startTime: new Date(), duration: 95, status: 'completed', provider: 'twilio', companyId: company },
      { sid: SID2, direction: 'outbound-dial', from: '+33939035000', to: '+212600000000', startTime: new Date(), duration: 0, status: 'no-answer', provider: 'twilio', companyId: String(company) },
      { sid: 'CAtest', isTest: true, startTime: new Date(), companyId: company },
    ],
    companies: [{ _id: company, name: 'DOJOO', userId: owner }],
    minutescompanies: [{ companyId: company, chargedCallSids: [SID1] }],
  });
  const costs = async (_db, calls) => new Map(calls.map((c) => [c.sid, c.sid === SID1 ? { amount: 0.0125, currency: 'USD' } : { amount: null, reason: 'pending' }]));
  const { items, summary } = await listAdminCalls(db, { limit: 50 }, { providerCosts: costs });
  assert.equal(items.length, 2);
  const a = items.find((i) => i.callId === SID1);
  assert.equal(a.direction, 'inbound');
  assert.equal(a.chargedLabel, '2 min');
  assert.equal(a.providerCostLabel, '0,0125 $');
  assert.deepEqual(a.client, { companyId: String(company), userId: String(owner), name: 'DOJOO' });
  const b = items.find((i) => i.callId === SID2);
  assert.equal(b.direction, 'outbound');
  assert.equal(b.chargedLabel, 'Non décompté');
  assert.equal(b.providerCostReason, 'pending');
  assert.equal(summary.failed7Days, 1);
  assert.equal(summary.shownProviderCostUsd, 0.01);
  const filtered = await listAdminCalls(db, { q: 'dojoo', direction: 'inbound' }, { providerCosts: costs });
  assert.deepEqual(filtered.items.map((i) => i.callId), [SID1]);
});

test('coût Telnyx : fiche sip-trunking (notre ID) + fiche call-control de la même session', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    const data = url.includes('record_type]=sip-trunking')
      ? [{ cost: '0.0310', currency: 'USD', telnyx_session_id: 'sess-1' }]
      : [{ cost: '0.0040', currency: 'USD', telnyx_session_id: 'sess-1' }];
    return { ok: true, status: 200, json: async () => ({ data }) };
  };
  const cost = await fetchTelnyxCost('v3:abc', { startedAt: '2026-12-13T10:00:00Z', key: 'k', fetchImpl, now: Date.parse('2026-12-13T12:00:00Z') });
  assert.deepEqual(cost, { amount: 0.035, currency: 'USD', legs: 2, source: 'telnyx' });
  assert.ok(urls[0].includes('filter[call_control_id]=v3%3Aabc'));
  assert.ok(urls[1].includes('filter[telnyx_session_id]=sess-1'));
  assert.ok(urls.every((u) => u.includes('filter[started_at][gte]=')));
});

test('coût Telnyx : relevé pas encore publié → null ; après 48 h → introuvable', async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) });
  assert.equal(await fetchTelnyxCost('v3:x', { startedAt: '2026-12-13T10:00:00Z', key: 'k', fetchImpl, now: Date.parse('2026-12-13T11:00:00Z') }), null);
  const late = await fetchTelnyxCost('v3:x', { startedAt: '2026-12-10T10:00:00Z', key: 'k', fetchImpl, now: Date.parse('2026-12-13T11:00:00Z') });
  assert.equal(late.missing, true);
});
