import mongoose from 'mongoose';

/**
 * Fiche client de la console admin (maquette validée le 13/12/2026) : coordonnées, adresse, numéros HARX,
 * abonnement et facturation, soldes. Lecture seule : base de données + API Stripe (clé STRIPE_SECRET_KEY).
 * Chaque bloc manquant reste à null : la console affiche « — ».
 */

const COUNTRY_NAMES = { FR: 'France', GB: 'Royaume-Uni', US: 'États-Unis', CA: 'Canada', MA: 'Maroc', BE: 'Belgique', CH: 'Suisse', ES: 'Espagne', DE: 'Allemagne', IT: 'Italie' };
const LANG_NAMES = { fr: 'Français', en: 'Anglais', ar: 'Arabe', es: 'Espagnol' };
const NOMAD_RATE_CENTS = { nomad_solo: 11, nomad_traveler: 19 };
const CURRENCY_SYMBOL = { eur: '€', gbp: '£', usd: '$', cad: '$ CA' };

const countryName = (code) => (code ? COUNTRY_NAMES[String(code).toUpperCase()] || String(code).toUpperCase() : null);

/** Pays d'un numéro E.164 (indicatifs servis par HARX). */
export function numberCountry(number) {
  const n = String(number || '').replace(/[^\d+]/g, '');
  if (n.startsWith('+33')) return 'France';
  if (n.startsWith('+44')) return 'Royaume-Uni';
  if (n.startsWith('+1')) return 'États-Unis / Canada';
  if (n.startsWith('+212')) return 'Maroc';
  return null;
}

/** Type d'un numéro (mobile, fixe national, fixe local, gratuit) d'après son indicatif. */
export function numberKind(number) {
  const n = String(number || '').replace(/[^\d+]/g, '');
  if (/^\+33[67]/.test(n) || /^\+447/.test(n)) return 'mobile';
  if (/^\+339/.test(n)) return 'national';
  if (/^\+33[1-5]/.test(n) || /^\+44[12]/.test(n)) return 'local';
  if (/^\+1(800|833|844|855|866|877|888)/.test(n) || /^\+33800/.test(n)) return 'tollfree';
  if (/^\+1/.test(n)) return 'local';
  return null;
}

/** Statut d'affichage d'un numéro (actif, en attente, suspendu, rendu). */
export function numberStatus(row) {
  const billing = String(row?.billingStatus || '');
  const status = String(row?.status || '');
  if (['terminated', 'release_failed'].includes(billing) || ['released', 'deleted'].includes(status)) return 'released';
  if (['suspended', 'payment_failed'].includes(billing)) return 'suspended';
  if (status === 'active' || ['active', 'trial'].includes(billing)) return 'active';
  return 'pending';
}

/** Montant lisible : 899 + 'eur' → « 8,99 € ». */
export function moneyLabel(cents, currency = 'eur') {
  if (cents == null || Number.isNaN(Number(cents))) return null;
  const value = (Number(cents) / 100).toFixed(2).replace('.', ',');
  const symbol = CURRENCY_SYMBOL[String(currency || 'eur').toLowerCase()] || String(currency).toUpperCase();
  return symbol === '$' ? `${value} $` : `${value} ${symbol}`;
}

function tierOf(plan) {
  const m = plan?.metadata;
  if (!m || typeof m !== 'object') return null;
  const entries = m instanceof Map ? [...m.entries()] : Object.entries(m);
  const e = entries.find(([k]) => String(k).trim().toLowerCase() === 'callcenter_tier');
  return e ? String(e[1]).trim().toLowerCase() : null;
}

async function stripeGet(path, key, fetchImpl) {
  const r = await fetchImpl(`https://api.stripe.com/v1/${path}`, { headers: { Authorization: `Bearer ${key}` } });
  if (!r.ok) return null;
  return r.json();
}

/** Client Stripe (adresse, moyen de paiement, TVA) et ses 10 dernières factures ; null sans clé ou en cas d'erreur. */
export async function loadStripeBilling(customerId, { key = process.env.STRIPE_SECRET_KEY, fetchImpl = fetch } = {}) {
  if (!customerId || !key) return null;
  try {
    const [customer, invoices] = await Promise.all([
      stripeGet(`customers/${encodeURIComponent(customerId)}?expand[]=invoice_settings.default_payment_method&expand[]=tax_ids`, key, fetchImpl),
      stripeGet(`invoices?customer=${encodeURIComponent(customerId)}&limit=10`, key, fetchImpl),
    ]);
    if (!customer || customer.deleted) return null;
    let pm = customer.invoice_settings?.default_payment_method || null;
    if (!pm || typeof pm !== 'object') {
      const list = await stripeGet(`payment_methods?customer=${encodeURIComponent(customerId)}&limit=1`, key, fetchImpl);
      pm = list?.data?.[0] || null;
    }
    const card = pm?.card;
    const live = String(key).startsWith('sk_live') || String(key).startsWith('rk_live');
    return {
      name: customer.name || null,
      address: customer.address || null,
      taxId: customer.tax_ids?.data?.[0]?.value || null,
      paymentMethod: card
        ? `${card.brand ? card.brand.charAt(0).toUpperCase() + card.brand.slice(1) : 'Carte'} •••• ${card.last4} · exp. ${String(card.exp_month).padStart(2, '0')}/${String(card.exp_year).slice(-2)}`
        : null,
      customerUrl: `https://dashboard.stripe.com/${live ? '' : 'test/'}customers/${customerId}`,
      invoices: (invoices?.data || []).map((i) => ({
        date: new Date((i.created || 0) * 1000).toISOString(),
        amountLabel: moneyLabel(i.total, i.currency),
        status: i.status,
        url: i.hosted_invoice_url || null,
      })),
    };
  } catch {
    return null;
  }
}

/**
 * Construit la fiche client. `companyId` : société titulaire (entreprise ou compte NOMAD) ; peut être null (REP).
 * `deps.stripe` permet de remplacer l'appel Stripe dans les tests.
 */
export async function buildClientSheet(db, { user, companyId, nomadProfile = null }, deps = {}) {
  const loadStripe = deps.stripe || loadStripeBilling;
  const cid = companyId && mongoose.isValidObjectId(String(companyId)) ? new mongoose.Types.ObjectId(String(companyId)) : null;

  const lastIp = Array.isArray(user?.ipHistory) ? [...user.ipHistory].reverse().find((h) => h?.action === 'register') || user.ipHistory[0] : null;
  let signupCountry = null;
  if (lastIp?.locationInfo?.location) {
    const tz = await db.collection('timezones').findOne({ _id: lastIp.locationInfo.location }, { projection: { countryName: 1 } });
    signupCountry = [tz?.countryName, lastIp.locationInfo.city].filter(Boolean).join(' (') + (tz?.countryName && lastIp.locationInfo.city ? ')' : '');
  } else if (lastIp?.locationInfo?.city) {
    signupCountry = lastIp.locationInfo.city;
  }
  const lang = user?.signup?.lang || null;

  const [company, numbers, subscriptions, minutes, tokens] = cid
    ? await Promise.all([
        db.collection('companies').findOne({ _id: cid }, { projection: { name: 1, contact: 1, country: 1, address: 1 } }),
        db.collection('phonenumbers').find({ companyId: cid }).sort({ createdAt: -1 }).limit(50).toArray(),
        db.collection('subscriptions').find({ companyId: String(cid) }).sort({ createdAt: -1 }).limit(5).toArray(),
        db.collection('minutescompanies').findOne({ companyId: cid }),
        db.collection('tokenscompanies').findOne({ companyId: cid }),
      ])
    : [null, [], [], null, null];

  const sub = subscriptions.find((s) => ['active', 'trialing', 'past_due'].includes(s.status)) || subscriptions[0] || null;
  const plan = sub?.planId ? await db.collection('subscriptionplans').findOne({ _id: sub.planId }) : null;
  const tier = tierOf(plan);
  const currency = String(plan?.currency || 'eur').toLowerCase();
  const stripe = sub?.stripeCustomerId ? await loadStripe(sub.stripeCustomerId) : null;

  const contactCountry = nomadProfile?.country || countryName(company?.country) || company?.contact?.country || null;
  const contact = {
    name: nomadProfile?.name || user?.fullName || company?.name || null,
    email: user?.email || null,
    phone: nomadProfile?.phone || user?.phone || company?.contact?.phone || null,
    country: contactCountry,
    signupCountry: signupCountry || null,
    language: lang ? LANG_NAMES[lang] || lang : null,
  };

  let address = null;
  const sa = stripe?.address;
  if (sa && (sa.line1 || sa.city)) {
    address = { line1: sa.line1 || null, line2: sa.line2 || null, postalCode: sa.postal_code || null, city: sa.city || null, country: countryName(sa.country), source: 'billing' };
  } else if (company?.address && typeof company.address === 'object') {
    const a = company.address;
    address = { line1: a.street || a.line1 || null, line2: a.line2 || null, postalCode: a.postalCode || a.zip || null, city: a.city || null, country: countryName(a.country) || a.country || null, source: 'profile' };
  }

  // `price` des formules : en unités (8.99), pas en centimes (cf. subscriptionFulfillment de l'orchestrateur).
  const priceLabel = plan && plan.price != null ? `${moneyLabel(Math.round(Number(plan.price) * 100), currency)} TTC / mois` : null;
  const offer = tier === 'nomad_solo' ? 'nomad' : tier === 'nomad_traveler' ? 'NOMAD Traveler' : plan?.name || null;

  const rate = NOMAD_RATE_CENTS[tier];
  const minutesLeft = Number(minutes?.minutes || 0);
  const balances = {
    callCredit: minutes ? (rate ? moneyLabel(Math.max(0, Math.round(minutesLeft * rate)), currency) : `${Math.max(0, Math.floor(minutesLeft))} min`) : null,
    includedInbound: tier === 'nomad_solo' && minutes ? `${Math.max(0, Math.floor(Number(minutes.includedInboundMinutes || 0)))} min sur 15` : null,
    aiTokens: tokens ? `${Number(tokens.tokens || 0).toLocaleString('fr-FR')}` : null,
    sms: rate ? 'Débités du crédit d’appels' : null,
  };

  let calls = [];
  if (cid) {
    try {
      calls = (await (deps.listCalls || (async (d, o) => (await import('./adminCallLog.js')).listAdminCalls(d, o)))(db, { companyId: String(cid), limit: 20 })).items;
    } catch (err) {
      console.warn('[admin] journal des appels de la fiche indisponible :', err?.message || err);
    }
  }
  return {
    ids: { userId: user?._id ? String(user._id) : null, companyId: cid ? String(cid) : null },
    calls,
    contact,
    address,
    numbers: numbers.map((n) => ({
      number: n.phoneNumber,
      country: numberCountry(n.phoneNumber),
      provider: n.provider || null,
      kind: numberKind(n.phoneNumber),
      sms: Boolean(n.features?.sms),
      status: numberStatus(n),
      since: n.createdAt ? new Date(n.createdAt).toISOString() : null,
      renewsAt: sub?.currentPeriodEnd && numberStatus(n) === 'active' ? new Date(sub.currentPeriodEnd).toISOString() : null,
    })),
    billing: sub || stripe
      ? {
          offer,
          priceLabel,
          status: sub?.status || null,
          nextChargeAt: sub?.currentPeriodEnd && !sub?.cancelAtPeriodEnd ? new Date(sub.currentPeriodEnd).toISOString() : null,
          paymentMethod: stripe?.paymentMethod || null,
          stripeCustomerId: sub?.stripeCustomerId || null,
          stripeCustomerUrl: stripe?.customerUrl || null,
          taxId: stripe?.taxId || null,
          billingName: stripe?.name || null,
          invoices: stripe?.invoices || [],
        }
      : null,
    balances,
  };
}
