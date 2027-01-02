import express from 'express';
import { register, login, verifyEmail, linkedInAuth, sendOTP, sendVerificationEmail, checkUserType, setProduct, verifyOTP, verifyAccount, generateVerificationCode, changePassword, linkedinSignIn, checkFirstLogin, changeUserType, resendVerification, checkEmail, checkPhone, reengageLogin, reengageRequest } from '../controllers/authController.js';
import rateLimit from 'express-rate-limit';
import { authenticate, optionalAuthenticate, requireBodySelfOrAdmin } from '../middleware/auth.js';
import { requireAdmin } from '../middleware/requireAdmin.js';
import { appSignup, unsubscribe, unsubscribePage, requestAccountDeletion, confirmAccountDeletion } from '../controllers/appSignupController.js';
import {
  nomadSignup, nomadResume, nomadEmailSend, nomadEmailConfirm, nomadPassword, nomadPhoneSend, nomadPhoneConfirm,
} from '../controllers/nomadQuickSignupController.js';

const router = express.Router();

router.post('/register', register);
router.post('/check-email', checkEmail);
router.post('/check-phone', checkPhone);
router.post('/login', login);
router.post('/verify-email', verifyEmail);
router.post('/reengage-login', reengageLogin);
// A real REP asks once or twice; keep this tight per client IP on top of the per-account cooldown.
const reengageRequestLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: Number(process.env.RATE_LIMIT_REENGAGE_REQUEST_MAX || 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests. Please try again later.', code: 'RATE_LIMITED' },
});
router.post('/reengage-request', reengageRequestLimiter, reengageRequest);
// Création de compte depuis l'application mobile (utils/appSignup.js) : quelques demandes par heure et par adresse IP.
const appSignupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: Number(process.env.RATE_LIMIT_APP_SIGNUP_MAX || 5),
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, code: 'RATE_LIMITED' },
});
router.post('/app-signup', appSignupLimiter, appSignup);
// Désabonnement des relances (lien et en-tête List-Unsubscribe des e-mails) : GET affiche, POST désabonne (un clic, RFC 8058).
router.get('/app-signup/unsubscribe', unsubscribePage);
router.post('/app-signup/unsubscribe', express.urlencoded({ extended: false, limit: '2kb' }), unsubscribe);
// Compte NOMAD / EXPAT ouvert avec un e-mail seul, puis activation après le paiement (services/nomadQuickSignupService.js).
const perHour = (max) => rateLimit({ windowMs: 60 * 60 * 1000, max, standardHeaders: true, legacyHeaders: false, message: { success: false, code: 'RATE_LIMITED' } });
const nomadCodeLimiter = perHour(Number(process.env.RATE_LIMIT_NOMAD_CODES_MAX || 40));
router.post('/nomad/signup', perHour(Number(process.env.RATE_LIMIT_NOMAD_SIGNUP_MAX || 10)), nomadSignup);
router.post('/nomad/resume', perHour(30), nomadResume);
router.post('/nomad/email/send', nomadCodeLimiter, authenticate, nomadEmailSend);
router.post('/nomad/email/confirm', nomadCodeLimiter, authenticate, nomadEmailConfirm);
router.post('/nomad/password', nomadCodeLimiter, authenticate, nomadPassword);
router.post('/nomad/phone/send', nomadCodeLimiter, authenticate, nomadPhoneSend);
router.post('/nomad/phone/confirm', nomadCodeLimiter, authenticate, nomadPhoneConfirm);
// Suppression du compte confirmée par un code e-mail (app mobile, connecté ou non) : services/accountDeletionCodeService.js.
const deletionRequestLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: Number(process.env.RATE_LIMIT_DELETION_REQUEST_MAX || 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, code: 'RATE_LIMITED' },
});
const deletionConfirmLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: Number(process.env.RATE_LIMIT_DELETION_CONFIRM_MAX || 20),
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, code: 'RATE_LIMITED' },
});
router.post('/account-deletion/request', deletionRequestLimiter, requestAccountDeletion);
router.post('/account-deletion/confirm', deletionConfirmLimiter, confirmAccountDeletion);
router.post('/linkedin', linkedInAuth);
router.post("/signin/linkedin", linkedinSignIn);

// Route pour envoyer l'OTP
router.post('/send-otp', sendOTP);

// Route pour vérifier l'OTP
router.post('/verify-otp', verifyOTP);
// Marks the account verified: only the account itself (token received after the e-mail / SMS code) or an admin.
router.post('/verify-account', authenticate, requireBodySelfOrAdmin, verifyAccount);
router.post('/generate-verification-code', generateVerificationCode);
router.post('/change-password', authenticate, changePassword);
// Sends a caller-chosen code to any address: no front uses it any more; administrators only.
router.post('/send-verification-email', authenticate, requireAdmin, sendVerificationEmail);
router.post('/check-first-login', authenticate, requireBodySelfOrAdmin, checkFirstLogin);
// The account itself (JWT), an admin, or — right after sign-up, before any token — the FIRST choice of a type only.
router.post('/change-user-type', optionalAuthenticate, changeUserType);
// Anonymous callers (sign-in screen, before the code) only learn the type; the rest needs the account's token.
router.post('/check-user-type', optionalAuthenticate, checkUserType);
router.post('/product', authenticate, setProduct);
router.post('/resend-verification', resendVerification);
export default router;