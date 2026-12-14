import express from 'express';
import {
  adminLogin,
  adminStats,
  adminUsers,
  adminUserDetail,
  adminUserFinancials,
  adminWalletOverview,
  adminMinutesPricing,
  adminUpdateMinutesPricing,
  adminPhoneLinePricing,
  adminUpdatePhoneLinePricing,
  adminCompanyPlans,
  adminUpdateCompanyPlan,
  adminRepPlans,
  adminUpdateRepPlan,
  adminObjectives,
  adminUpdateObjectives,
  adminOnboardingSatisfaction,
  adminCountries,
  adminUpdateCountryRetractionDays,
  adminUserStatus,
  adminDeleteUser,
  adminBulkDeleteUsers,
  adminCallLog,
  adminSignupFollowup,
} from '../controllers/adminController.js';
import { authenticate } from '../middleware/auth.js';
import { requireAdmin } from '../middleware/requireAdmin.js';
import emailHistoryRoutes from './emailHistoryRoutes.js';

const router = express.Router();

router.post('/login', adminLogin);
router.get('/stats', authenticate, requireAdmin, adminStats);
router.get('/users', authenticate, requireAdmin, adminUsers);
// Suppression en masse (même service que la suppression unitaire) : déclarée avant /users/:userId.
router.post('/users/bulk-delete', authenticate, requireAdmin, adminBulkDeleteUsers);
router.get('/calls', authenticate, requireAdmin, adminCallLog);
router.get('/signup-followup', authenticate, requireAdmin, adminSignupFollowup);
router.get('/users/:userId', authenticate, requireAdmin, adminUserDetail);
router.patch('/users/:userId/financials', authenticate, requireAdmin, adminUserFinancials);
// Désactivation (réversible) et suppression définitive d'un compte : maquettes A2, A2b, A3.
router.patch('/users/:userId/status', authenticate, requireAdmin, adminUserStatus);
router.delete('/users/:userId', authenticate, requireAdmin, adminDeleteUser);
router.get('/wallet/overview', authenticate, requireAdmin, adminWalletOverview);
router.get('/pricing/minutes', authenticate, requireAdmin, adminMinutesPricing);
router.patch('/pricing/minutes', authenticate, requireAdmin, adminUpdateMinutesPricing);
router.get('/pricing/phone-line', authenticate, requireAdmin, adminPhoneLinePricing);
router.patch('/pricing/phone-line', authenticate, requireAdmin, adminUpdatePhoneLinePricing);
router.get('/plans/company', authenticate, requireAdmin, adminCompanyPlans);
router.patch('/plans/company/:planId', authenticate, requireAdmin, adminUpdateCompanyPlan);
router.get('/plans/rep', authenticate, requireAdmin, adminRepPlans);
router.patch('/plans/rep/:planId', authenticate, requireAdmin, adminUpdateRepPlan);
router.get('/objectives', authenticate, requireAdmin, adminObjectives);
router.patch('/objectives', authenticate, requireAdmin, adminUpdateObjectives);
router.get('/onboarding-satisfaction', authenticate, requireAdmin, adminOnboardingSatisfaction);
router.get('/countries', authenticate, requireAdmin, adminCountries);
router.patch('/countries/:countryId/retraction-days', authenticate, requireAdmin, adminUpdateCountryRetractionDays);
router.use('/email-history', authenticate, requireAdmin, emailHistoryRoutes);

export default router;
