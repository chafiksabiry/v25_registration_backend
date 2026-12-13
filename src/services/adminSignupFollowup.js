import { JOURNEY_MILESTONES, summarizeJourney } from '../utils/signupJourney.js';

/**
 * Suivi des inscriptions à finir (console admin, page « Inscriptions à finir ») : chaque compte dont le parcours est enregistré
 * et pas terminé, l'étape à faire, depuis quand, et les relances déjà faites. Seules relances existantes aujourd'hui : les e-mails
 * de relance des comptes créés dans l'app (appSignup.relance, e-mails 2 et 3). L'agent de relance ajoutera les autres canaux.
 */

const FOLLOWED_STEPS = JOURNEY_MILESTONES.filter((s) => s !== 'first_login_app');
const DAY = 86400000;

const time = (v) => {
  const t = v ? new Date(v).getTime() : NaN;
  return Number.isFinite(t) ? t : null;
};
const iso = (t) => (t === null ? null : new Date(t).toISOString());

export function offerOf(user) {
  if (user?.typeUser === 'rep') return 'rep';
  const o = user?.signup?.offer;
  return o === 'nomad' || o === 'cloud' || o === 'taas' ? o : null;
}

/** Étape à faire : la première étape suivie, après la dernière franchie, qui n'est pas encore franchie. */
export function nextStepOf(summary) {
  const lastIdx = summary.lastReached ? FOLLOWED_STEPS.indexOf(summary.lastReached) : -1;
  for (let i = Math.max(lastIdx + 1, 0); i < FOLLOWED_STEPS.length; i++) {
    const step = summary.steps.find((s) => s.id === FOLLOWED_STEPS[i]);
    if (!step?.reached) return FOLLOWED_STEPS[i];
  }
  return null;
}

export function followupRow(user, now = Date.now()) {
  const summary = summarizeJourney(user);
  if (!summary.recorded) return null;
  const lastAt = summary.lastReached ? time(summary.steps.find((s) => s.id === summary.lastReached)?.at) : null;
  const relance = user?.appSignup?.relance || {};
  const count = Math.max(0, Number(relance.step) || 0);
  const lastSent = time(relance.lastSentAt);
  const stoppedAt = time(relance.stoppedAt);
  const finished = summary.status === 'finished';
  const disabled = user?.disabled === true;
  return {
    userId: String(user._id),
    name: user.fullName || null,
    email: user.email,
    offer: offerOf(user),
    lastStep: summary.lastReached,
    nextStep: finished ? null : nextStepOf(summary),
    blockedSince: finished ? null : iso(lastAt),
    reminders: { count, lastAt: iso(lastSent), lastChannel: count ? 'email' : null },
    next: null,
    state: finished ? 'finished' : disabled ? 'stopped' : stoppedAt !== null ? 'stopped' : 'active',
    stopReason: disabled ? 'compte désactivé' : stoppedAt !== null ? relance.stopReason || 'relances terminées' : null,
    finishedAt: finished ? summary.steps.find((s) => s.id === 'onboarding_finished')?.at || null : null,
    _blockedMs: !finished && lastAt !== null ? now - lastAt : null,
    _lastSentMs: lastSent,
  };
}

/**
 * @param {import('mongodb').Db} db
 * @param {{ offer?: string, now?: number }} opts
 */
export async function listSignupFollowup(db, { offer = '', now = Date.now() } = {}) {
  const since30 = new Date(now - 30 * DAY);
  const users = await db.collection('users').find(
    { 'journey.account_created': { $exists: true }, typeUser: { $ne: 'admin' }, $or: [{ 'journey.onboarding_finished': { $exists: false } }, { 'journey.onboarding_finished': { $gte: since30 } }] },
    { projection: { fullName: 1, email: 1, typeUser: 1, signup: 1, journey: 1, disabled: 1, 'appSignup.relance': 1 } },
  ).sort({ 'journey.account_created': -1 }).limit(1000).toArray();

  const rows = users.map((u) => followupRow(u, now)).filter(Boolean);
  const open = rows.filter((r) => r.state !== 'finished');
  const summary = {
    open: open.filter((r) => r.state === 'active').length,
    stuck7Days: open.filter((r) => r.state === 'active' && r._blockedMs !== null && r._blockedMs > 7 * DAY).length,
    sent7Days: rows.filter((r) => r._lastSentMs !== null && now - r._lastSentMs <= 7 * DAY).length,
    finishedAfter30Days: rows.filter((r) => r.state === 'finished' && r.reminders.count > 0).length,
  };
  const order = { active: 0, stopped: 1, finished: 2 };
  const items = rows
    .filter((r) => !offer || r.offer === offer)
    .sort((a, b) => order[a.state] - order[b.state] || (b._blockedMs || 0) - (a._blockedMs || 0))
    .map(({ _blockedMs, _lastSentMs, ...r }) => r);
  return { items, summary };
}
