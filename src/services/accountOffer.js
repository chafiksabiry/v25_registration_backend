import mongoose from 'mongoose';
import User from '../models/User.js';
import CompanyMembership from '../models/CompanyMembership.js';
import { ENTITLED_STATUSES, productFromPlanMetadata } from './companyProduct.js';

/**
 * Offre réelle d'un compte (NOMAD / CLOUD) et, pour CLOUD, son produit (Receptionist / Entreprise / Contact Centre).
 *
 * Le type « historique » du compte (`typeUser: 'call-center'`, `product: 'callcentre'`) est le même pour toute inscription
 * téléphonie : il ne dit pas l'offre. L'offre se lit sur les sociétés du compte :
 *  1. dernier palier connu de l'abonnement (même règle que getLastKnownCompanyProduct : abonnement actif ou en essai le
 *     plus récent, sinon le plus récent à palier connu quel que soit son statut) ;
 *  2. sinon le profil enregistré par le portail (`accountProfile` : « solo » = NOMAD, « company » = CLOUD, produit inconnu) ;
 *  3. sinon inconnue (null).
 *
 * Correspondance palier -> offre / produit (identifiants de plan du code : companyProduct.js PRODUCT_IDS, et
 * v25_callcenter_front src/domain/plans.ts ; noms figés par NON-REGRESSION.md, « Receptionist (ex-Accueil / Secrétariat) »,
 * « Entreprise (ex-Full Scope) », « Contact Centre (ex-Multi-clients) ») :
 *  - nomad_solo    -> NOMAD                    (vérifié : plan « Nomad Solo »)
 *  - accueil       -> CLOUD + Receptionist     (vérifié : plan « Accueil / Secrétariat »)
 *  - full_scope    -> CLOUD + Entreprise       (vérifié : plan « Company Full Scope In & Out »)
 *  - multi_clients -> CLOUD + Contact Centre   (vérifié : plan « Contact Centre Multi-clients »)
 * Anciennes valeurs (essentiel, equipe, multi_pays) : ramenées aux paliers ci-dessus par normalizePlanId (code existant),
 * correspondance métier NON VÉRIFIÉE auprès du fondateur.
 *
 * Règle du fondateur (25/11/2026) : « si avec d'autres membres ça ne peut pas être NOMAD ». NOMAD est une offre d'une seule
 * personne : un compte dont une société compte d'autres membres (mêmes comptes que le refus COMPANY_HAS_MEMBERS de la
 * suppression : agents rattachés par `employerCompanyId` / `employments.companyId`, et accès `CompanyMembership`, le titulaire
 * exclu) n'est jamais NOMAD. Un palier CLOUD de l'une de ses sociétés donne CLOUD + produit ; sinon (palier nomad_solo, ancien
 * « essentiel », ou seul profil « solo » : données incohérentes) CLOUD, produit inconnu (`membersOverride: true`).
 *
 * Parcours d'entrée (fondateur, 25/11/2026 : « l'offre et le produit choisis à l'inscription font foi ») : quand le compte porte
 * `signup.offer` (posé à la création, utils/signupJourney.js), il prime sur la déduction ci-dessus (`source: 'signup'`). La règle
 * des membres reste : un `signup.offer` NOMAD avec d'autres membres donne la déduction (jamais NOMAD). Produit CLOUD : celui du
 * parcours, sinon celui déduit de l'abonnement. Sans `signup.offer` (comptes antérieurs) : déduction inchangée.
 */
export const OFFERS = ['nomad', 'cloud'];
/** Offres du parcours d'entrée (utils/signupJourney.js SIGNUP_OFFERS). */
export const SIGNUP_OFFER_VALUES = ['nomad', 'cloud', 'taas'];
export const CLOUD_PRODUCTS = ['receptionist', 'entreprise', 'contact_centre'];

const TIER_OFFER = {
  nomad_solo: { offer: 'nomad', product: null },
  accueil: { offer: 'cloud', product: 'receptionist' },
  full_scope: { offer: 'cloud', product: 'entreprise' },
  multi_clients: { offer: 'cloud', product: 'contact_centre' },
};

const UNKNOWN = Object.freeze({ offer: null, product: null, source: null, tier: null, accountProfile: null });

/** Offre et produit d'un palier canonique (companyProduct.js) ; null si le palier est inconnu. */
export function offerFromTier(tier) {
  return TIER_OFFER[tier] ? { ...TIER_OFFER[tier] } : null;
}

/** Offre d'après le profil du portail (`accountProfile`) ; le produit CLOUD n'y est pas : null. */
export function offerFromAccountProfile(profile) {
  if (profile === 'solo') return { offer: 'nomad', product: null };
  if (profile === 'company') return { offer: 'cloud', product: null };
  return null;
}

/**
 * Résolution à partir de lectures injectées (une société après l'autre, comme pour l'e-mail de suppression).
 * `hasOtherMembers` (facultatif, booléen) : une société du compte compte d'autres membres -> jamais NOMAD (règle ci-dessus).
 * @returns {Promise<{offer: 'nomad'|'cloud'|null, product: string|null, source: 'subscription'|'accountProfile'|null, tier: string|null, accountProfile: string|null, membersOverride?: true}>}
 */
export async function resolveAccountOfferDetail({ companyIds, lastKnownTier, workspaceStates, hasOtherMembers = false, signup = null }) {
  return applySignupOffer(await inferAccountOfferDetail({ companyIds, lastKnownTier, workspaceStates, hasOtherMembers }), signup, { hasOtherMembers });
}

/**
 * Le parcours d'entrée prime sur l'offre déduite (voir l'en-tête) ; règle des membres gardée. Pure.
 * @param {object} inferred résultat de la déduction (abonnement, profil du portail)
 * @param {{offer?: string, product?: string}|null} signup `user.signup`
 */
export function applySignupOffer(inferred, signup, { hasOtherMembers = false } = {}) {
  const offer = SIGNUP_OFFER_VALUES.includes(signup?.offer) ? signup.offer : null;
  if (!offer) return inferred;
  if (offer === 'nomad' && hasOtherMembers) {
    // « Si avec d'autres membres ça ne peut pas être NOMAD » : la déduction (qui ne donne jamais NOMAD dans ce cas) décide.
    return inferred.offer ? inferred : { ...UNKNOWN, offer: 'cloud', source: 'signup', membersOverride: true };
  }
  const product = offer === 'cloud'
    ? (CLOUD_PRODUCTS.includes(signup.product) ? signup.product : inferred.offer === 'cloud' ? inferred.product : null)
    : null;
  return { offer, product, source: 'signup', tier: inferred.tier || null, accountProfile: inferred.accountProfile || null };
}

async function inferAccountOfferDetail({ companyIds, lastKnownTier, workspaceStates, hasOtherMembers = false }) {
  if (!companyIds.length) return { ...UNKNOWN };
  // Avec d'autres membres, un palier NOMAD ne décide pas : on cherche un palier CLOUD dans les autres sociétés.
  let nomadTier = null;
  for (const id of companyIds) {
    const tier = await lastKnownTier(id);
    const fromTier = offerFromTier(tier);
    if (!fromTier) continue;
    if (hasOtherMembers && fromTier.offer === 'nomad') {
      nomadTier = nomadTier || tier;
      continue;
    }
    return { ...fromTier, source: 'subscription', tier, accountProfile: null };
  }
  if (nomadTier) return { offer: 'cloud', product: null, source: 'subscription', tier: nomadTier, accountProfile: null, membersOverride: true };
  for (const st of (await workspaceStates(companyIds)) || []) {
    const profile = st?.data?.accountProfile;
    const fromProfile = offerFromAccountProfile(profile);
    if (!fromProfile) continue;
    if (hasOtherMembers && fromProfile.offer === 'nomad') {
      return { offer: 'cloud', product: null, source: 'accountProfile', tier: null, accountProfile: profile, membersOverride: true };
    }
    return { ...fromProfile, source: 'accountProfile', tier: null, accountProfile: profile };
  }
  return { ...UNKNOWN };
}

/**
 * Dernier palier connu d'une société à partir de ses abonnements déjà lus (triés du plus récent au plus ancien) :
 * même règle que getLastKnownCompanyProduct (abonnement actif ou en essai le plus récent, sinon les 20 plus récents).
 */
export function lastKnownTierFromSubscriptions(subscriptions, planById) {
  const tierOf = (sub) => (sub?.planId ? productFromPlanMetadata(planById.get(String(sub.planId))?.metadata) : null);
  const entitled = subscriptions.find((s) => ENTITLED_STATUSES.includes(String(s?.status ?? '').trim().toLowerCase()));
  const fromEntitled = tierOf(entitled);
  if (fromEntitled) return fromEntitled;
  for (const sub of subscriptions.slice(0, 20)) {
    const tier = tierOf(sub);
    if (tier) return tier;
  }
  return null;
}

/**
 * NOMAD Traveler (pass de 21 jours, paiement unique) : le serveur principal (v25_comporchestrator_back,
 * services/nomadTraveler.js) enregistre un abonnement local de référence `traveler_<paiement>` (TRAVELER_SUB_PREFIX) sur un
 * plan de palier `nomad_traveler` (nomadOffers.js TRAVELER_TIER, métadonnée `callcenter_tier`). Valeurs recopiées ici (même
 * base MongoDB, pas de dépendance entre dépôts). L'un ou l'autre suffit, comme isTravelerLive côté serveur principal.
 */
export const TRAVELER_SUB_PREFIX = 'traveler_';
export const TRAVELER_TIER = 'nomad_traveler';

/** Un abonnement lu est-il un pass Traveler (référence `traveler_…` ou plan de palier `nomad_traveler`) ? */
export function isTravelerSubscription(sub, planById) {
  if (!sub) return false;
  if (String(sub.stripeSubscriptionId || '').startsWith(TRAVELER_SUB_PREFIX)) return true;
  const metadata = sub.planId ? planById?.get(String(sub.planId))?.metadata : null;
  const source = metadata instanceof Map ? Object.fromEntries(metadata.entries()) : metadata;
  if (!source || typeof source !== 'object') return false;
  const tier = Object.entries(source).find(([k]) => String(k).trim().toLowerCase() === 'callcenter_tier')?.[1];
  return String(tier ?? '').trim().toLowerCase() === TRAVELER_TIER;
}

/**
 * Compte Traveler : le DERNIER abonnement de la société (le plus récent, quel que soit son statut : pass en cours ou terminé)
 * est un pass Traveler. Abonnements triés du plus récent au plus ancien.
 */
export function travelerFromSubscriptions(subscriptions, planById) {
  return isTravelerSubscription((subscriptions || [])[0], planById);
}

/** Statuts où le pass court encore (LIVE de services/nomadTraveler.js du serveur principal). */
export const TRAVELER_LIVE_STATUSES = ['active', 'trialing', 'past_due', 'unpaid'];

/**
 * Pass Traveler terminé, calculé à chaque lecture (bascule automatique à la date de fin, sans action admin) : statut hors LIVE
 * (canceled, incomplete_expired…), OU date de fin (`currentPeriodEnd`) passée, OU fin automatique engagée par le serveur principal
 * (`travelerEnd.status` 'releasing' ou 'done', expireTravelers).
 */
export function travelerPassEnded(sub, now = Date.now()) {
  if (!sub) return false;
  if (!TRAVELER_LIVE_STATUSES.includes(String(sub.status ?? '').trim().toLowerCase())) return true;
  const end = sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd).getTime() : NaN;
  if (Number.isFinite(end) && end <= now) return true;
  return ['releasing', 'done'].includes(String(sub.travelerEnd?.status ?? ''));
}

const bothIdForms = (values) => {
  const out = [];
  for (const v of values) {
    if (v == null) continue;
    out.push(String(v));
    if (mongoose.isValidObjectId(String(v))) out.push(new mongoose.Types.ObjectId(String(v)));
  }
  return out;
};

/**
 * Lecture des sociétés titulaires (`companies.userId`) avec, pour chacune, les comptes qui y sont rattachés : agents
 * (`users.employerCompanyId`, `users.employments.companyId`) et accès d'équipe (`companymemberships.companyId`). Mêmes critères
 * que otherMembersCount (accountClosureService.js) ; le titulaire est retiré ensuite (otherMembersOf).
 */
export function companiesWithMembersPipeline(userIds) {
  return [
    { $match: { userId: { $in: bothIdForms(userIds) } } },
    { $lookup: { from: User.collection.collectionName, localField: '_id', foreignField: 'employerCompanyId', as: 'employerAgents' } },
    { $lookup: { from: User.collection.collectionName, localField: '_id', foreignField: 'employments.companyId', as: 'employedAgents' } },
    { $lookup: { from: CompanyMembership.collection.collectionName, localField: '_id', foreignField: 'companyId', as: 'memberships' } },
    {
      $project: {
        _id: 1,
        userId: 1,
        employerAgentIds: '$employerAgents._id',
        employedAgentIds: '$employedAgents._id',
        memberUserIds: '$memberships.userId',
      },
    },
  ];
}

/** Autres membres d'une société lue par companiesWithMembersPipeline (titulaire exclu ; un agent compté une fois). */
export function otherMembersOf(company) {
  const owner = String(company?.userId);
  const agents = new Set([...(company?.employerAgentIds || []), ...(company?.employedAgentIds || [])].map(String));
  agents.delete(owner);
  const members = (company?.memberUserIds || []).filter((u) => String(u) !== owner).length;
  return agents.size + members;
}

const createdAtDesc = (a, b) => new Date(b?.createdAt || 0) - new Date(a?.createdAt || 0);

/**
 * Offre de plusieurs comptes en lectures groupées (liste admin) : 4 requêtes au plus, quel que soit le nombre de comptes
 * (sociétés avec leurs autres membres, abonnements, plans, profils du portail). Seules les sociétés dont le compte est titulaire (`companies.userId`)
 * comptent, comme pour l'e-mail de suppression.
 * @returns {Promise<Map<string, {offer, product, source, tier, accountProfile, companyId, traveler?}>>} clé = id du compte
 */
export async function loadAccountOffers(db, userIds, { signups = null, now = Date.now() } = {}) {
  const result = new Map();
  const ids = [...new Set((userIds || []).map(String))];
  // Parcours d'entrée déjà lus par l'appelant (liste, fiche) : aucune lecture en plus. Comptes sans société : le parcours suffit.
  const signupOf = (id) => (signups && typeof signups.get === 'function' ? signups.get(String(id)) || null : null);
  ids.forEach((id) => result.set(id, { ...applySignupOffer({ ...UNKNOWN }, signupOf(id)), companyId: null }));
  if (!ids.length) return result;

  // Sociétés du compte ET leurs autres membres dans la même lecture (pas de requête en plus) : mêmes comptes que
  // otherMembersCount (accountClosureService.js), le refus COMPANY_HAS_MEMBERS de la suppression.
  const companies = await db.collection('companies').aggregate(companiesWithMembersPipeline(ids)).toArray();
  if (!companies.length) return result;

  const companyKeys = bothIdForms(companies.map((c) => c._id));
  const [subscriptions, states] = await Promise.all([
    db
      .collection('subscriptions')
      .find({ companyId: { $in: companyKeys } })
      .project({ companyId: 1, status: 1, planId: 1, createdAt: 1, stripeSubscriptionId: 1, currentPeriodEnd: 1, 'travelerEnd.status': 1 })
      .toArray(),
    db
      .collection('callcenter_workspace_state')
      .find({ companyId: { $in: companyKeys }, scope: 'company' })
      .project({ companyId: 1, 'data.accountProfile': 1 })
      .toArray(),
  ]);

  const planIds = [...new Set(subscriptions.map((s) => s.planId).filter(Boolean).map(String))];
  const plans = planIds.length
    ? await db.collection('subscriptionplans').find({ _id: { $in: bothIdForms(planIds) } }).project({ metadata: 1 }).toArray()
    : [];
  const planById = new Map(plans.map((p) => [String(p._id), p]));

  const subsByCompany = new Map();
  for (const sub of subscriptions) {
    const key = String(sub.companyId);
    if (!subsByCompany.has(key)) subsByCompany.set(key, []);
    subsByCompany.get(key).push(sub);
  }
  subsByCompany.forEach((list) => list.sort(createdAtDesc));
  const statesByCompany = new Map();
  for (const st of states) {
    const key = String(st.companyId);
    if (!statesByCompany.has(key)) statesByCompany.set(key, []);
    statesByCompany.get(key).push(st);
  }

  const companiesByUser = new Map();
  const usersWithMembers = new Set();
  for (const c of companies) {
    const key = String(c.userId);
    if (!companiesByUser.has(key)) companiesByUser.set(key, []);
    companiesByUser.get(key).push(String(c._id));
    if (otherMembersOf(c) > 0) usersWithMembers.add(key);
  }

  for (const [userId, companyIds] of companiesByUser) {
    if (!result.has(userId)) continue;
    const tierByCompany = new Map();
    let stateRows = [];
    const resolved = await resolveAccountOfferDetail({
      companyIds,
      hasOtherMembers: usersWithMembers.has(userId),
      signup: signupOf(userId),
      lastKnownTier: async (id) => {
        const tier = lastKnownTierFromSubscriptions(subsByCompany.get(id) || [], planById);
        tierByCompany.set(id, tier);
        return tier;
      },
      workspaceStates: async (list) => {
        stateRows = list.flatMap((id) => (statesByCompany.get(id) || []).map((st) => ({ ...st, companyId: id })));
        return stateRows;
      },
    });
    // Société qui a donné l'offre (fiche admin : profil NOMAD de cette société).
    let companyId = null;
    if (resolved.source === 'subscription') companyId = companyIds.find((id) => tierByCompany.get(id) === resolved.tier) || null;
    if (resolved.source === 'accountProfile') companyId = stateRows.find((st) => st?.data?.accountProfile === resolved.accountProfile)?.companyId || null;
    // Offre du parcours d'entrée : la société du palier ou du profil si l'un a été lu, sinon la première société du compte.
    if (resolved.source === 'signup') {
      companyId = (resolved.tier && companyIds.find((id) => tierByCompany.get(id) === resolved.tier))
        || (resolved.accountProfile && stateRows.find((st) => st?.data?.accountProfile === resolved.accountProfile)?.companyId)
        || companyIds[0] || null;
    }
    const offerCompanyId = resolved.offer ? companyId : null;
    // Pass NOMAD Traveler (fiche admin : textes de désactivation / suppression propres au pass) : compte NOMAD seulement.
    const companySubs = offerCompanyId ? subsByCompany.get(offerCompanyId) || [] : [];
    const traveler = resolved.offer === 'nomad' && Boolean(offerCompanyId) && travelerFromSubscriptions(companySubs, planById);
    // Pass terminé (textes « pass terminé ») : calculé à la lecture, d'après la date de fin du dernier abonnement (le pass).
    const travelerEnded = traveler && travelerPassEnded(companySubs[0], now);
    result.set(userId, { ...resolved, companyId: offerCompanyId, traveler, travelerEnded });
  }
  return result;
}

/** Offre d'un seul compte (fiche admin) : mêmes lectures groupées que la liste. */
export async function loadAccountOffer(db, userId, { signup = null, now = Date.now() } = {}) {
  const signups = signup ? new Map([[String(userId), signup]]) : null;
  return (await loadAccountOffers(db, [userId], { signups, now })).get(String(userId));
}
