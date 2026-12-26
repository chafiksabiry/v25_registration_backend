import express from 'express';
import rateLimit from 'express-rate-limit';
import { quizLeadService, QuizLeadError } from '../services/quizLeadService.js';
import { unsubscribePage, unsubscribeWith } from '../controllers/appSignupController.js';

/** Quiz public NOMAD / EXPAT (/nomad/quiz). Limite large : les réseaux mobiles partagent une même adresse IP entre beaucoup de visiteurs. */
const router = express.Router();
const limiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: Number(process.env.RATE_LIMIT_QUIZ_MAX || 120),
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, code: 'RATE_LIMITED' },
});
const fail = (res, err) => {
  if (err instanceof QuizLeadError) return res.status(err.statusCode).json({ success: false, code: err.code });
  console.error('[quiz]', err?.message || err);
  return res.status(500).json({ success: false, code: 'QUIZ_FAILED' });
};

router.post('/start', limiter, async (req, res) => {
  try { res.json(await quizLeadService.start(req.body)); } catch (err) { fail(res, err); }
});
router.post('/result', limiter, async (req, res) => {
  try { res.json((await quizLeadService.complete(req.body)).response); } catch (err) { fail(res, err); }
});
router.get('/unsubscribe', unsubscribePage);
router.post('/unsubscribe', express.urlencoded({ extended: false, limit: '2kb' }), unsubscribeWith((t) => quizLeadService.unsubscribe(t)));

export default router;
