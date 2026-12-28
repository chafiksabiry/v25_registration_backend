/**
 * Contrôle des numéros (console admin) : numéros que Twilio et Telnyx facturent à HARX, comparés aux numéros
 * que HARX attribue et facture à ses clients. LECTURE SEULE (base, Stripe, Twilio, Telnyx). Données internes.
 */
const PAID = ['active', 'trialing'];
const RELEASED = ['released', 'terminated', 'deleted', 'cancelled', 'canceled', 'failed'];
const CANADA = /^\+1(204|226|236|249|250|263|289|306|343|354|365|367|368|382|403|416|418|428|431|437|438|450|468|474|506|514|519|548|579|581|584|587|604|613|639|647|672|683|705|709|742|753|778|780|782|807|819|825|867|873|879|902|905)/;
const OTHER_ENV = { production: 'Numéro de production', recette: 'Numéro de recette' };
const TTL_MS = 5 * 60 * 1000;
const ORDER = ['missing', 'unpaid', 'line_canceled', 'orphan', 'misrouted', 'shared'];

export const parseNumbers = (v) => String(v || '').match(/\+\d{8,15}/g) || [];
export const isReleased = (p) => String(p?.billingStatus || '') !== 'release_failed'
  && (RELEASED.includes(String(p?.status || '').toLowerCase()) || p?.billingStatus === 'terminated');
export function countryOf(n) {
  if (n.startsWith('+33')) return 'FR';
  if (n.startsWith('+44')) return 'GB';
  if (CANADA.test(n)) return 'CA';
  return n.startsWith('+1') ? 'US' : null;
}
/** Environnement vers lequel les appels reçus sont dirigés. */
export function routeOf(url) {
  try {
    const host = new URL(url).host;
    if (host.includes('recette')) return 'recette';
    return host.includes('production') || host.endsWith('harx.ai') ? 'production' : 'other';
  } catch {
    return 'none';
  }
}

/** Rapprochement pur. suppliers.x = null si le fournisseur est illisible : on ne conclut alors rien sur ses numéros. */
export function reconcile({ suppliers, lines, trials = [], senders = [], environment = 'production' }) {
  const held = [...(suppliers.twilio || []), ...(suppliers.telnyx || [])];
  const heldNumbers = new Set(held.map((n) => n.number));
  const byNumber = new Map(lines.map((l) => [l.number, l]));
  const items = held.map((n) => {
    const l = byNumber.get(n.number);
    const situations = [];
    let usage = null;
    if (!l) {
      if (trials.includes(n.number)) usage = 'Appels d’essai HARX';
      else if (senders.includes(n.number)) usage = 'SMS de validation HARX';
      // Compte fournisseur partagé par la recette et la production : un numéro branché sur l'autre environnement n'est pas un écart.
      else if (OTHER_ENV[n.route] && n.route !== environment) usage = OTHER_ENV[n.route];
      else situations.push('orphan');
    } else {
      if (!l.client) situations.push('orphan');
      else if (!l.billing?.paid) situations.push('unpaid');
      if (l.lineStatus && !PAID.includes(l.lineStatus)) situations.push('line_canceled');
      if (n.supplier === 'twilio' && !l.connectedApp && n.route !== environment) situations.push('misrouted');
      if (trials.includes(n.number)) situations.push('shared');
    }
    return { number: n.number, supplier: n.supplier, held: true, monthlyCostUsd: n.cost ?? null, client: l?.client || null, usage, billing: l?.billing || null, situations };
  });
  for (const l of lines) {
    if (heldNumbers.has(l.number) || suppliers[l.supplier] === null) continue;
    items.push({ number: l.number, supplier: l.supplier, held: false, monthlyCostUsd: null, client: l.client, usage: null, billing: l.billing, situations: ['missing'] });
  }
  const rank = (i) => (i.situations.length ? ORDER.indexOf(i.situations[0]) : ORDER.length);
  return items.sort((a, b) => rank(a) - rank(b) || String(a.client?.name || '').localeCompare(String(b.client?.name || ''), 'fr') || a.number.localeCompare(b.number));
}

async function getJson(url, headers, fetchImpl) {
  const r = await fetchImpl(url, { headers, signal: AbortSignal.timeout(15000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

export async function fetchTwilioNumbers(env, fetchImpl) {
  const h = { Authorization: `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64')}` };
  const api = 'https://api.twilio.com';
  const accounts = (await getJson(`${api}/2010-04-01/Accounts.json?PageSize=1000`, h, fetchImpl)).accounts.filter((a) => a.status !== 'closed');
  const list = (await Promise.all(accounts.map(async (a) => {
    const out = [];
    let next = `/2010-04-01/Accounts/${a.sid}/IncomingPhoneNumbers.json?PageSize=1000`;
    while (next) {
      const page = await getJson(api + next, h, fetchImpl);
      for (const n of page.incoming_phone_numbers) out.push({ supplier: 'twilio', number: n.phone_number, route: routeOf(n.voice_url) });
      next = page.next_page_uri;
    }
    return out;
  }))).flat();
  const prices = {};
  await Promise.all([...new Set(list.map((n) => countryOf(n.number)).filter(Boolean))].map(async (cc) => {
    const p = await getJson(`https://pricing.twilio.com/v1/PhoneNumbers/Countries/${cc}`, h, fetchImpl).catch(() => null);
    const local = p?.phone_number_prices?.find((x) => x.number_type === 'local');
    if (local && String(p.price_unit).toUpperCase() === 'USD') prices[cc] = Number(local.current_price);
  }));
  return list.map((n) => ({ ...n, cost: prices[countryOf(n.number)] ?? null }));
}

export async function fetchTelnyxNumbers(env, fetchImpl) {
  const h = { Authorization: `Bearer ${env.TELNYX_API_KEY}` };
  const list = [];
  for (let page = 1; ; page += 1) {
    const r = await getJson(`https://api.telnyx.com/v2/phone_numbers?page[size]=250&page[number]=${page}`, h, fetchImpl);
    for (const n of r.data) list.push({ supplier: 'telnyx', number: n.phone_number, route: 'other', type: n.phone_number_type });
    if (page >= (r.meta?.total_pages || 1)) break;
  }
  const key = (n) => `${countryOf(n.number)}:${n.type}`;
  const prices = {};
  await Promise.all([...new Set(list.map(key))].map(async (k) => {
    const [cc, type] = k.split(':');
    const r = await getJson(`https://api.telnyx.com/v2/available_phone_numbers?filter[country_code]=${cc}&filter[phone_number_type]=${type}&filter[limit]=1`, h, fetchImpl).catch(() => null);
    const cost = r?.data?.[0]?.cost_information;
    if (cost && cost.currency === 'USD') prices[k] = Number(cost.monthly_cost);
  }));
  return list.map((n) => ({ ...n, cost: prices[key(n)] ?? null }));
}

const SYMBOL = { eur: '€', usd: '$', gbp: '£', cad: '$ CA' };
/** « 8,99 € / mois » à partir de l'abonnement Stripe. */
export function subscriptionLabel(sub) {
  const items = sub?.items?.data || [];
  if (!items.length) return null;
  const cents = items.reduce((s, i) => s + (i.price?.unit_amount || 0) * (i.quantity ?? 1), 0);
  const currency = String(items[0].price?.currency || 'eur').toLowerCase();
  const { interval, interval_count: count = 1 } = items[0].price?.recurring || {};
  const unit = interval === 'year' ? 'an' : 'mois';
  return `${(cents / 100).toFixed(2).replace('.', ',')} ${SYMBOL[currency] || currency.toUpperCase()} / ${count > 1 ? `${count} ${unit}` : unit}`;
}

/** Numéros attribués par HARX, avec le client et son abonnement lu chez Stripe (à défaut, le statut en base). */
export async function loadLines(db, env, fetchImpl) {
  const numbers = (await db.collection('phonenumbers').find({}).toArray()).filter((p) => p.phoneNumber && !isReleased(p));
  const [subs, companies] = await Promise.all([
    db.collection('subscriptions').find({}, { projection: { companyId: 1, status: 1, stripeSubscriptionId: 1 } }).toArray(),
    db.collection('companies').find({}, { projection: { name: 1, userId: 1 } }).toArray(),
  ]);
  const h = { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` };
  const cache = new Map();
  const stripe = (id) => {
    if (!id || !env.STRIPE_SECRET_KEY) return null;
    if (!cache.has(id)) cache.set(id, getJson(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(id)}`, h, fetchImpl).catch(() => null));
    return cache.get(id);
  };
  const companyById = new Map(companies.map((c) => [String(c._id), c]));
  const perCompany = new Map();
  for (const p of numbers) perCompany.set(String(p.companyId), (perCompany.get(String(p.companyId)) || 0) + 1);
  return Promise.all(numbers.map(async (p) => {
    const cid = String(p.companyId);
    const company = companyById.get(cid);
    const open = subs.filter((s) => String(s.companyId) === cid && !['canceled', 'incomplete_expired'].includes(s.status));
    const read = await Promise.all(open.map(async (s) => {
      const live = await stripe(s.stripeSubscriptionId);
      return { status: live?.status || s.status, label: subscriptionLabel(live) || 'Abonnement hors Stripe' };
    }));
    const best = read.find((s) => PAID.includes(s.status)) || read[0];
    const line = p.stripeSubscriptionId ? await stripe(p.stripeSubscriptionId) : null;
    return {
      number: p.phoneNumber,
      supplier: p.provider || 'twilio',
      connectedApp: p.status === 'connected_app',
      client: company ? { userId: company.userId ? String(company.userId) : null, name: company.name || 'Sans nom' } : null,
      billing: best ? { label: best.label, paid: PAID.includes(best.status), numbers: perCompany.get(cid) } : null,
      lineStatus: line?.status || null,
    };
  }));
}

const cents = (list) => Math.round(list.reduce((s, i) => s + (i.monthlyCostUsd || 0), 0) * 100) / 100;
let cached = null;
let running = null;

export async function numbersControl(db, { refresh = false, env = process.env, fetchImpl = fetch, now = Date.now } = {}) {
  if (!refresh && cached && now() - cached.at < TTL_MS) return cached.data;
  if (running) return running;
  running = (async () => {
    const unreadable = [];
    const read = async (name, configured, fn) => {
      try {
        if (!configured) throw new Error('clé absente');
        return await fn(env, fetchImpl);
      } catch (error) {
        console.warn(`[admin-numeros] ${name} illisible :`, String(error?.message || '').slice(0, 120));
        unreadable.push(name);
        return null;
      }
    };
    const [twilio, telnyx, lines] = await Promise.all([
      read('Twilio', env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN, fetchTwilioNumbers),
      read('Telnyx', env.TELNYX_API_KEY, fetchTelnyxNumbers),
      loadLines(db, env, fetchImpl),
    ]);
    const items = reconcile({
      suppliers: { twilio, telnyx },
      lines,
      trials: [...parseNumbers(env.TRIAL_CALL_NUMBERS), ...parseNumbers(env.TRIAL_CALL_NUMBERS_EXTRA)],
      senders: parseNumbers(env.TWILIO_PHONE_NUMBER),
      environment: String(env.RAILWAY_ENVIRONMENT_NAME || 'production').toLowerCase(),
    });
    const held = items.filter((i) => i.held);
    const data = {
      items,
      summary: {
        checkedAt: new Date(now()).toISOString(),
        held: held.length,
        twilio: held.filter((i) => i.supplier === 'twilio').length,
        telnyx: held.filter((i) => i.supplier === 'telnyx').length,
        monthlyCostUsd: cents(held),
        orphanCostUsd: cents(items.filter((i) => i.situations[0] === 'orphan')),
        unreadable,
      },
    };
    if (!unreadable.length) cached = { at: now(), data };
    return data;
  })();
  try {
    return await running;
  } finally {
    running = null;
  }
}
