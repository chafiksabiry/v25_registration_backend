import { accountClosureService, sendClosureError } from '../services/accountClosureService.js';
import { tokenUserId } from '../middleware/auth.js';
import authService from '../services/authService.js';
import { getAdminStats, listUsers } from '../services/adminService.js';
import { getUserDetail, updateUserFinancials } from '../services/adminUserDetailService.js';
import { getWalletOverview } from '../services/adminWalletService.js';
import {
  getMinutesPricing,
  getPhoneLinePricing,
  updateMinutesPricing,
  updatePhoneLinePricing,
} from '../services/adminPricingService.js';
import {
  listCompanyPlans,
  listRepPlans,
  updateCompanyPlan,
  updateRepPlan,
} from '../services/adminPlansService.js';
import {
  getHarxObjectivesOverview,
  updateHarxObjectives,
} from '../services/adminObjectivesService.js';
import { listOnboardingSatisfaction } from '../services/adminOnboardingSatisfactionService.js';
import { listCountries, updateCountryRetractionDays } from '../services/adminCountriesService.js';

export const adminLogin = async (req, res) => {
  try {
    const { email, password } = req.body;
    const result = await authService.adminLogin(email, password, req);
    res.status(200).json({
      message: 'Admin login successful',
      data: result,
    });
  } catch (error) {
    res.status(401).json({ message: error.message || 'Invalid admin credentials' });
  }
};

export const adminStats = async (_req, res) => {
  try {
    const data = await getAdminStats();
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ message: error.message || 'Failed to load admin stats' });
  }
};

export const adminUsers = async (req, res) => {
  try {
    const data = await listUsers({
      page: req.query.page,
      limit: req.query.limit,
      search: req.query.search,
      typeUser: req.query.typeUser,
      verified: req.query.verified,
      onboardingStatus: req.query.onboardingStatus,
      planName: req.query.planName,
      status: req.query.status,
      offer: req.query.offer,
      journey: typeof req.query.journey === 'string' ? req.query.journey : '',
    });
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ message: error.message || 'Failed to load users' });
  }
};

/** Contrôle des numéros : fournisseurs (Twilio, Telnyx) face à la facturation HARX. ?refresh=1 relit tout. */
export const adminNumbers = async (req, res) => {
  try {
    const { numbersControl } = await import('../services/adminNumbers.js');
    const mongoose = (await import('mongoose')).default;
    const data = await numbersControl(mongoose.connection.db, { refresh: req.query.refresh === '1' });
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('[admin-numeros] échec :', String(error?.message || '').slice(0, 200));
    res.status(500).json({ message: 'Impossible de lire le contrôle des numéros.' });
  }
};

export const adminCallLog = async (req, res) => {
  try {
    const { listAdminCalls } = await import('../services/adminCallLog.js');
    const mongoose = (await import('mongoose')).default;
    const data = await listAdminCalls(mongoose.connection.db, {
      q: typeof req.query.q === 'string' ? req.query.q.slice(0, 120) : '',
      direction: req.query.direction === 'inbound' || req.query.direction === 'outbound' ? req.query.direction : '',
      companyId: typeof req.query.companyId === 'string' ? req.query.companyId : '',
      limit: req.query.limit,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('[admin-calls] échec :', String(error?.message || '').slice(0, 200));
    res.status(500).json({ message: 'Impossible de lire le journal des appels.' });
  }
};

export const adminSignupFollowup = async (req, res) => {
  try {
    const { listSignupFollowup } = await import('../services/adminSignupFollowup.js');
    const mongoose = (await import('mongoose')).default;
    const offer = ['nomad', 'cloud', 'taas', 'rep'].includes(req.query.offer) ? req.query.offer : '';
    const data = await listSignupFollowup(mongoose.connection.db, { offer });
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ success: true, data });
  } catch (error) {
    console.error('[admin-signup-followup] échec :', String(error?.message || '').slice(0, 200));
    res.status(500).json({ message: 'Impossible de lire le suivi des inscriptions.' });
  }
};

export const adminUserDetail = async (req, res) => {
  try {
    const data = await getUserDetail(req.params.userId);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(error.statusCode || 500).json({ message: error.message || 'Failed to load user detail' });
  }
};

export const adminUserFinancials = async (req, res) => {
  try {
    const data = await updateUserFinancials(req.params.userId, req.body);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(error.statusCode || 500).json({ message: error.message || 'Failed to update financials' });
  }
};

export const adminWalletOverview = async (_req, res) => {
  try {
    const data = await getWalletOverview();
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ message: error.message || 'Failed to load wallet overview' });
  }
};

export const adminMinutesPricing = async (_req, res) => {
  try {
    const data = await getMinutesPricing();
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ message: error.message || 'Failed to load minutes pricing' });
  }
};

export const adminUpdateMinutesPricing = async (req, res) => {
  try {
    const data = await updateMinutesPricing(req.body);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(error.statusCode || 500).json({ message: error.message || 'Failed to update minutes pricing' });
  }
};

export const adminPhoneLinePricing = async (_req, res) => {
  try {
    const data = await getPhoneLinePricing();
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ message: error.message || 'Failed to load phone line pricing' });
  }
};

export const adminUpdatePhoneLinePricing = async (req, res) => {
  try {
    const data = await updatePhoneLinePricing(req.body);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(error.statusCode || 500).json({ message: error.message || 'Failed to update phone line pricing' });
  }
};

export const adminCompanyPlans = async (_req, res) => {
  try {
    const data = await listCompanyPlans();
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ message: error.message || 'Failed to load company plans' });
  }
};

export const adminUpdateCompanyPlan = async (req, res) => {
  try {
    const data = await updateCompanyPlan(req.params.planId, req.body);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(error.statusCode || 500).json({ message: error.message || 'Failed to update company plan' });
  }
};

export const adminRepPlans = async (_req, res) => {
  try {
    const data = await listRepPlans();
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ message: error.message || 'Failed to load rep plans' });
  }
};

export const adminUpdateRepPlan = async (req, res) => {
  try {
    const data = await updateRepPlan(req.params.planId, req.body);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(error.statusCode || 500).json({ message: error.message || 'Failed to update rep plan' });
  }
};

export const adminCountries = async (_req, res) => {
  try {
    const data = await listCountries();
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ message: error.message || 'Failed to load countries' });
  }
};

export const adminUpdateCountryRetractionDays = async (req, res) => {
  try {
    const data = await updateCountryRetractionDays(req.params.countryId, req.body.retractionDays);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(error.statusCode || 500).json({ message: error.message || 'Failed to update country' });
  }
};

export const adminObjectives = async (_req, res) => {
  try {
    const data = await getHarxObjectivesOverview();
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({ message: error.message || 'Failed to load HARX objectives' });
  }
};

export const adminUpdateObjectives = async (req, res) => {
  try {
    const data = await updateHarxObjectives(req.body);
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(error.statusCode || 500).json({ message: error.message || 'Failed to update HARX objectives' });
  }
};

export const adminOnboardingSatisfaction = async (req, res) => {
  try {
    const data = await listOnboardingSatisfaction({
      page: req.query.page,
      limit: req.query.limit,
      search: req.query.search,
      scoredOnly: req.query.scoredOnly,
    });
    res.status(200).json({ success: true, data });
  } catch (error) {
    res.status(500).json({
      message: error.message || 'Failed to load onboarding satisfaction',
    });
  }
};

/** PATCH /api/admin/users/:userId/status — `{ disabled: boolean, reason?: string }` : désactive ou réactive le compte (maquettes A2, A2b). */
export const adminUserStatus = async (req, res) => {
  try {
    const data = await accountClosureService.setDisabled({
      userId: req.params.userId,
      disabled: req.body?.disabled,
      reason: req.body?.reason,
      admin: { userId: tokenUserId(req.user), name: req.user?.fullName || req.user?.email || null },
    });
    res.status(200).json({ success: true, data });
  } catch (error) {
    sendClosureError(res, error);
  }
};

/** DELETE /api/admin/users/:userId — `{ confirmEmail }` (l'email du compte, retapé) : suppression définitive (maquette A3). */
/** Suppression en masse : POST /api/admin/users/bulk-delete { userIds (≤ 50), confirmText « SUPPRIMER n » } ; résultat par compte. */
export const adminBulkDeleteUsers = async (req, res) => {
  try {
    const data = await accountClosureService.bulkDeleteAccounts({
      userIds: req.body?.userIds,
      confirmText: req.body?.confirmText,
      admin: { userId: tokenUserId(req.user) },
      // Suppression forcée des comptes avec équipe : `force: true` + « FORCER n ».
      force: req.body?.force === true,
    });
    res.status(200).json({ success: true, data });
  } catch (error) {
    sendClosureError(res, error);
  }
};

export const adminDeleteUser = async (req, res) => {
  try {
    const data = await accountClosureService.deleteAccount({
      userId: req.params.userId,
      actor: { type: 'admin', userId: tokenUserId(req.user) },
      confirmEmail: req.body?.confirmEmail,
    });
    res.status(200).json({ success: true, data });
  } catch (error) {
    sendClosureError(res, error);
  }
};
