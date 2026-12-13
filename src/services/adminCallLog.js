import mongoose from 'mongoose';

/**
 * Journal des appels (console admin) : une ligne par appel avec l'ID de l'appel, l'ID client,
 * les minutes décomptées par HARX (pilotage) et le coût réel du fournisseur (Twilio ou Telnyx), pour
 * comparer le vrai coût à la facturation. Données internes : jamais montrées au client.
 */

const MAX_LIMIT = 200;
const COST_CACHE = 'call_provider_costs';

const toOid = (v) => (v && mongoose.isValidObjectId(String(v)) ? new mongoose.Types.ObjectId(String(v)) : null);
const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function normalizeDirection(d) {
  return String(d || '').toLowerCase().startsWith('inbound') ? 'inbound' : 'outbound';
}

/** Minutes décomptées par HARX : appel présent dans chargedCallSids, minute entamée due, facteur tracé s'il existe. */
export function chargedMinutes(call, { chargedSids, factors }) {
  const sid = String(call?.sid || '');
  if (!sid || !chargedSids?.has(sid)) return null;
  const base = Math.max(1, Math.ceil((Number(call.duration) || 0) / 60));
  const factor = Number(factors?.get(sid)) > 1 ? Number(factors.get(sid)) : 1;
  return Math.round(base * factor * 100) / 100;
}

function twilioAuth(env = process.env) {
  const sid = env.TWILIO_ACCOUNT_SID;
  const token = env.TWILIO_AUTH_TOKEN;
  if (!sid || !token) return null;
  return { sid, header: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}` };
}

async function twilioJson(url, auth, fetchImpl) {
  const r = await fetchImpl(url, { headers: { Authorization: auth.header } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`twilio ${r.status}`);
  return r.json();
}

/**
 * Coût Twilio d'un appel : jambe principale + jambes enfants (renvoi vers l'app, transfert).
 * Retourne null tant que Twilio n'a pas encore calculé le prix (quelques minutes après la fin).
 */
export async function fetchTwilioCost(callSid, { accounts, auth, fetchImpl = fetch }) {
  for (const account of accounts) {
    const base = `https://api.twilio.com/2010-04-01/Accounts/${account}/Calls`;
    const parent = await twilioJson(`${base}/${callSid}.json`, auth, fetchImpl);
    if (!parent) continue;
    const children = await twilioJson(`${base}.json?ParentCallSid=${callSid}&PageSize=50`, auth, fetchImpl);
    const legs = [parent, ...((children && children.calls) || [])];
    if (legs.some((l) => l.price === null || l.price === undefined) && ['completed', 'busy', 'no-answer', 'failed', 'canceled'].includes(parent.status)) {
      // Prix pas encore publié par Twilio sur au moins une jambe.
      return null;
    }
    const amount = legs.reduce((sum, l) => sum + Math.abs(Number(l.price) || 0), 0);
    return { amount: Math.round(amount * 10000) / 10000, currency: String(parent.price_unit || 'USD').toUpperCase(), legs: legs.length, source: 'twilio' };
  }
  return { amount: null, currency: null, legs: 0, source: 'twilio', missing: true };
}

/**
 * Coût Telnyx d'un appel : relevés « detail_records ». La fiche sip-trunking porte notre ID
 * (call_control_id) et le coût opérateur ; la fiche call-control de la même session
 * (telnyx_session_id) porte les frais de contrôle d'appel. Les deux sont additionnés.
 * null tant que Telnyx n'a pas publié les relevés (jusqu'à 48 h après l'appel).
 */
export async function fetchTelnyxCost(callControlId, { startedAt, key, fetchImpl = fetch, now = Date.now() }) {
  const start = startedAt ? new Date(startedAt).getTime() : now;
  const range = `&filter[started_at][gte]=${encodeURIComponent(new Date(start - 24 * 3600e3).toISOString())}`
    + `&filter[started_at][lte]=${encodeURIComponent(new Date(start + 48 * 3600e3).toISOString())}`;
  const get = async (q) => {
    const r = await fetchImpl(`https://api.telnyx.com/v2/detail_records?${q}${range}&page[size]=50`, { headers: { Authorization: `Bearer ${key}` } });
    if (!r.ok) throw new Error(`telnyx ${r.status}`);
    return ((await r.json()) || {}).data || [];
  };
  const trunk = await get(`filter[record_type]=sip-trunking&filter[call_control_id]=${encodeURIComponent(callControlId)}`);
  if (!trunk.length) {
    return now - start > 48 * 3600e3 ? { amount: null, currency: null, legs: 0, source: 'telnyx', missing: true } : null;
  }
  const sessions = [...new Set(trunk.map((r) => r.telnyx_session_id).filter(Boolean))];
  const control = [];
  for (const sessionId of sessions) {
    control.push(...(await get(`filter[record_type]=call-control&filter[telnyx_session_id]=${encodeURIComponent(sessionId)}`)));
  }
  const records = [...trunk, ...control];
  const amount = records.reduce((sum, r) => sum + Math.abs(Number(r.cost) || 0), 0);
  return { amount: Math.round(amount * 10000) / 10000, currency: String(trunk[0].currency || 'USD').toUpperCase(), legs: records.length, source: 'telnyx' };
}

async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

/** Coûts fournisseur : cache Mongo d'abord, puis Twilio (uniquement les prix définitifs sont mis en cache). */
export async function providerCosts(db, calls, { fetchImpl = fetch, env = process.env, subaccountsByCompany = new Map() } = {}) {
  const twilioCalls = calls.filter((c) => (c.provider || 'twilio') === 'twilio' && /^CA[0-9a-f]{32}$/i.test(String(c.sid || '')));
  const telnyxCalls = calls.filter((c) => c.provider === 'telnyx' && String(c.sid || '').startsWith('v3:'));
  const sids = [...twilioCalls, ...telnyxCalls].map((c) => String(c.sid));
  const cached = sids.length ? await db.collection(COST_CACHE).find({ sid: { $in: sids } }).toArray() : [];
  const bySid = new Map(cached.map((d) => [d.sid, d]));
  const auth = twilioAuth(env);
  const toFetch = twilioCalls.filter((c) => !bySid.has(String(c.sid)));
  if (auth && toFetch.length) {
    await mapLimit(toFetch, 6, async (c) => {
      const company = c.companyId ? String(c.companyId) : '';
      const accounts = [auth.sid, ...(subaccountsByCompany.get(company) || [])];
      try {
        const cost = await fetchTwilioCost(String(c.sid), { accounts, auth, fetchImpl });
        if (cost && cost.amount !== null) {
          const doc = { sid: String(c.sid), ...cost, fetchedAt: new Date() };
          bySid.set(doc.sid, doc);
          await db.collection(COST_CACHE).updateOne({ sid: doc.sid }, { $set: doc }, { upsert: true });
        } else if (cost?.missing) {
          bySid.set(String(c.sid), { sid: String(c.sid), amount: null, missing: true });
        }
      } catch (err) {
        console.warn('[admin-calls] coût Twilio illisible :', String(err?.message || err).slice(0, 120));
      }
    });
  }
  const telnyxKey = env.TELNYX_API_KEY;
  const telnyxToFetch = telnyxCalls.filter((c) => !bySid.has(String(c.sid)));
  if (telnyxKey && telnyxToFetch.length) {
    await mapLimit(telnyxToFetch, 4, async (c) => {
      try {
        const cost = await fetchTelnyxCost(String(c.sid), { startedAt: c.startTime || c.createdAt, key: telnyxKey, fetchImpl });
        if (cost && cost.amount !== null) {
          const doc = { sid: String(c.sid), ...cost, fetchedAt: new Date() };
          bySid.set(doc.sid, doc);
          await db.collection(COST_CACHE).updateOne({ sid: doc.sid }, { $set: doc }, { upsert: true });
        } else if (cost?.missing) {
          bySid.set(String(c.sid), { sid: String(c.sid), amount: null, missing: true });
        }
      } catch (err) {
        console.warn('[admin-calls] coût Telnyx illisible :', String(err?.message || err).slice(0, 120));
      }
    });
  }
  const out = new Map();
  for (const c of calls) {
    const sid = String(c.sid || '');
    const provider = c.provider || 'twilio';
    const hit = bySid.get(sid);
    const hasKey = provider === 'telnyx' ? Boolean(telnyxKey) : Boolean(auth);
    if (provider !== 'twilio' && provider !== 'telnyx') out.set(sid, { amount: null, currency: null, reason: 'provider_not_supported' });
    else if (!hasKey && !hit) out.set(sid, { amount: null, currency: null, reason: 'no_credentials' });
    else if (!hit) out.set(sid, { amount: null, currency: null, reason: 'pending' });
    else if (hit.missing) out.set(sid, { amount: null, currency: null, reason: 'not_found' });
    else out.set(sid, { amount: hit.amount, currency: hit.currency, legs: hit.legs || 1 });
  }
  return out;
}

export function costLabel(cost) {
  if (!cost || cost.amount === null || cost.amount === undefined) return null;
  const symbol = cost.currency === 'USD' ? '$' : cost.currency === 'EUR' ? '€' : ` ${cost.currency}`;
  return `${cost.amount.toFixed(4).replace('.', ',')} ${symbol}`.replace('  ', ' ');
}

/**
 * Liste des appels. Filtres : q (ID d'appel, ID client, numéro, nom d'entreprise), direction, companyId.
 */
export async function listAdminCalls(db, { q = '', direction = '', companyId = '', limit = 100 } = {}, deps = {}) {
  const max = Math.min(Math.max(Number(limit) || 100, 1), MAX_LIMIT);
  const and = [{ isTest: { $ne: true } }];
  const cid = toOid(companyId);
  if (cid) and.push({ $or: [{ companyId: cid }, { companyId: String(cid) }] });
  if (direction === 'inbound') and.push({ direction: { $in: ['inbound', 'Inbound'] } });
  if (direction === 'outbound') and.push({ direction: { $nin: ['inbound', 'Inbound'] } });
  const term = String(q || '').trim();
  if (term) {
    const or = [{ sid: term }, { call_id: term }];
    const oid = toOid(term);
    if (oid) or.push({ companyId: oid }, { companyId: String(oid) }, { 'handledBy.userId': oid });
    const digits = term.replace(/[^\d]/g, '');
    if (digits.length >= 6) or.push({ from: { $regex: escapeRegex(digits) } }, { to: { $regex: escapeRegex(digits) } });
    if (!oid && term.length >= 2) {
      const companies = await db.collection('companies').find({ name: { $regex: escapeRegex(term), $options: 'i' } }, { projection: { _id: 1 } }).limit(50).toArray();
      for (const c of companies) or.push({ companyId: c._id }, { companyId: String(c._id) });
    }
    and.push({ $or: or });
  }
  const filter = { $and: and };
  const calls = await db.collection('calls').find(filter, {
    projection: { sid: 1, call_id: 1, direction: 1, from: 1, to: 1, startTime: 1, createdAt: 1, duration: 1, status: 1, provider: 1, companyId: 1, 'handledBy.userId': 1, 'handledBy.name': 1 },
  }).sort({ startTime: -1 }).limit(max).toArray();

  const companyIds = [...new Set(calls.map((c) => (c.companyId ? String(c.companyId) : '')).filter(Boolean))];
  const companyOids = companyIds.map(toOid).filter(Boolean);
  const sids = calls.map((c) => String(c.sid || '')).filter(Boolean);
  const [companies, wallets, decisions, apps] = await Promise.all([
    companyOids.length ? db.collection('companies').find({ _id: { $in: companyOids } }, { projection: { name: 1, userId: 1 } }).toArray() : [],
    companyOids.length ? db.collection('minutescompanies').find({ companyId: { $in: companyOids } }, { projection: { companyId: 1, chargedCallSids: 1 } }).toArray() : [],
    sids.length ? db.collection('callcreditdecisions').find({ sid: { $in: sids } }, { projection: { sid: 1, factor: 1 } }).toArray() : [],
    companyOids.length ? db.collection('connectedapps').find({ companyId: { $in: companyOids }, subaccountSid: { $ne: null } }, { projection: { companyId: 1, subaccountSid: 1 } }).toArray() : [],
  ]);
  const companyById = new Map(companies.map((c) => [String(c._id), c]));
  const chargedSids = new Set(wallets.flatMap((w) => (w.chargedCallSids || []).map(String)));
  const factors = new Map(decisions.map((d) => [String(d.sid), d.factor]));
  const subaccountsByCompany = new Map();
  for (const a of apps) {
    const k = String(a.companyId);
    subaccountsByCompany.set(k, [...(subaccountsByCompany.get(k) || []), a.subaccountSid]);
  }
  const costs = await (deps.providerCosts || providerCosts)(db, calls, { subaccountsByCompany, ...(deps.costOptions || {}) });

  const items = calls.map((c) => {
    const sid = String(c.sid || c.call_id || c._id);
    const company = c.companyId ? companyById.get(String(c.companyId)) : null;
    const minutes = chargedMinutes(c, { chargedSids, factors });
    const cost = costs.get(String(c.sid || '')) || { amount: null, currency: null, reason: 'pending' };
    return {
      callId: sid,
      startedAt: c.startTime ? new Date(c.startTime).toISOString() : c.createdAt ? new Date(c.createdAt).toISOString() : null,
      direction: normalizeDirection(c.direction),
      from: c.from || null,
      to: c.to || null,
      durationSec: Number(c.duration) || 0,
      status: c.status || null,
      provider: c.provider || 'twilio',
      chargedMinutes: minutes,
      chargedLabel: minutes === null ? 'Non décompté' : `${String(minutes).replace('.', ',')} min`,
      providerCost: cost.amount,
      providerCurrency: cost.currency,
      providerCostLabel: costLabel(cost),
      providerCostReason: cost.amount === null ? cost.reason || 'pending' : null,
      client: c.companyId ? { companyId: String(c.companyId), userId: company?.userId ? String(company.userId) : null, name: company?.name || null } : null,
    };
  });

  const now = Date.now();
  const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
  const since7 = new Date(now - 7 * 24 * 3600 * 1000);
  const base = cid ? { isTest: { $ne: true }, $or: [{ companyId: cid }, { companyId: String(cid) }] } : { isTest: { $ne: true } };
  const [today, last7Days, failed7Days] = await Promise.all([
    db.collection('calls').countDocuments({ ...base, startTime: { $gte: dayStart } }),
    db.collection('calls').countDocuments({ ...base, startTime: { $gte: since7 } }),
    db.collection('calls').countDocuments({ ...base, startTime: { $gte: since7 }, status: { $in: ['failed', 'busy', 'no-answer', 'canceled'] } }),
  ]);
  const withCost = items.filter((i) => i.providerCost !== null && i.providerCurrency === 'USD');
  return {
    items,
    summary: {
      today,
      last7Days,
      failed7Days,
      shownProviderCostUsd: Math.round(withCost.reduce((s, i) => s + i.providerCost, 0) * 100) / 100,
      shownChargedMinutes: Math.round(items.reduce((s, i) => s + (i.chargedMinutes || 0), 0) * 100) / 100,
    },
  };
}
