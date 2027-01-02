import { nomadQuickSignupService as service } from '../services/nomadQuickSignupService.js';

const run = (fn) => async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    return res.json({ success: true, data: await fn(req) });
  } catch (err) {
    if (!err?.statusCode) console.error('[nomad-signup]', err?.message || err);
    return res.status(err?.statusCode || 500).json({ success: false, code: err?.statusCode ? err.code : 'INTERNAL_ERROR', ...(err?.retryAfter ? { retryAfter: err.retryAfter } : {}) });
  }
};
const me = (req) => req.user.userId;

export const nomadSignup = run((req) => service.signup(req.body, req));
export const nomadResume = run((req) => service.resume(req.body?.token));
export const nomadEmailSend = run((req) => service.sendEmailCode(me(req), req.body));
export const nomadEmailConfirm = run((req) => service.confirmEmail(me(req), req.body?.code));
export const nomadPassword = run((req) => service.setFirstPassword(me(req), req.body?.password));
export const nomadPhoneSend = run((req) => service.sendPhoneCode(me(req), req.body?.phone));
export const nomadPhoneConfirm = run((req) => service.confirmPhone(me(req), req.body?.code));
