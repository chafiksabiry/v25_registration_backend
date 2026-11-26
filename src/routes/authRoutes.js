import express from 'express';
import { register, login, verifyEmail, linkedInAuth, sendOTP, sendVerificationEmail, checkUserType, setProduct, verifyOTP, verifyAccount, generateVerificationCode, changePassword, linkedinSignIn, checkFirstLogin, changeUserType, resendVerification, checkEmail, checkPhone, reengageLogin, reengageRequest, inviteLogin } from '../controllers/authController.js';
import rateLimit from 'express-rate-limit';
import { authenticate } from '../middleware/auth.js';
import { appSignup, unsubscribe, unsubscribePage, requestAccountDeletion, confirmAccountDeletion } from '../controllers/appSignupController.js';

const router = express.Router();

router.post('/register', register);
router.post('/check-email', checkEmail);
router.post('/check-phone', checkPhone);
router.post('/login', login);
router.post('/verify-email', verifyEmail);
router.post('/reengage-login', reengageLogin);
// Lien d'accès direct d'une invitation : même limite par IP que les autres échanges de jeton.
router.post('/invite-login', rateLimit({ windowMs: 60 * 60 * 1000, max: Number(process.env.RATE_LIMIT_INVITE_LOGIN_MAX || 60), standardHeaders: true, legacyHeaders: false, message: { success: false, error: 'Too many requests. Please try again later.', code: 'RATE_LIMITED' } }), inviteLogin);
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
router.post('/verify-account', verifyAccount);
router.post('/generate-verification-code', generateVerificationCode);
router.post('/change-password', authenticate, changePassword);
router.post('/send-verification-email', sendVerificationEmail);
router.post('/check-first-login', checkFirstLogin);
router.post('/change-user-type', changeUserType);
router.post('/check-user-type', checkUserType);
router.post('/product', authenticate, setProduct);
router.post('/resend-verification', resendVerification);
export default router;