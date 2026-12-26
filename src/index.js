// FORCE UPDATE: Debug logs added
import { fileURLToPath } from 'url';
import path from 'path';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import rateLimit from 'express-rate-limit';
import authRoutes from './routes/authRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import plansRoutes from './routes/plansRoutes.js';
import userRoutes from './routes/userRoutes.js';
import newsletterRoutes from './routes/newsletterRoutes.js';
import countryWaitlistRoutes from './routes/countryWaitlistRoutes.js';
import quizRoutes from './routes/quizRoutes.js';
import callCenterRoutes from './routes/callCenterRoutes.js';
import agentInvitationRoutes from './routes/agentInvitationRoutes.js';
import companyMemberRoutes from './routes/companyMemberRoutes.js';
import zohoWebhookRoutes from './routes/zohoWebhookRoutes.js';
import { errorHandler } from './middleware/errorHandler.js';
import { attachTeamPresence } from './realtime/teamPresence.js';
import { startNomadRelanceJob } from './jobs/nomadRelanceJob.js';

dotenv.config();

const app = express();
app.set('trust proxy', 1); // Use '1' to trust the first proxy (Netlify/Railway)
const PORT = process.env.PORT;
// Connect to MongoDB
mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/filemanager')
  .then(() => console.log('Connected to MongoDB'))
  .catch(err => console.error('MongoDB connection error:', err));
// CORS allow-list (never reflect an arbitrary origin with credentials in production).
// Extra origins: CORS_ORIGIN (comma-separated) and the origin of FRONTEND_URL.
const originOf = (value) => {
  try { return new URL(String(value).trim()).origin; } catch { return ''; }
};
const allowedOrigins = new Set([
  'https://harx.ai',
  'https://www.harx.ai',
  'https://api.harx.ai',
  'https://harxv25callcenterfront.netlify.app',
  'https://harx26connection-recette.netlify.app',
  'https://harx25register.netlify.app',
  ...String(process.env.CORS_ORIGIN || '').split(',').map(originOf),
  originOf(process.env.FRONTEND_URL || ''),
  ...(process.env.NODE_ENV === 'production'
    ? []
    : ['http://localhost:5157', 'http://localhost:5173', 'http://localhost:3000']),
].filter(Boolean));
const corsOptions = {
  // No Origin header (curl, server-to-server) is allowed; browsers must come from the allow-list.
  origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin)),
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-User-Id'],
  credentials: true,
  optionsSuccessStatus: 200
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions)); // Enable pre-flight across-the-board

const logoPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'logo-pink.png');
app.get('/email/logo-pink.png', (_req, res) => {
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Cache-Control', 'public, max-age=86400');
  res.type('png');
  res.sendFile(logoPath);
});

// Light HARX header (1120x631 JPEG, ~28 KB): remote fallback of the inline cid:harx-logo image.
const emailLogoPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'harx-email-logo.jpg');
app.get('/email/harx-logo.jpg', (_req, res) => {
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Cache-Control', 'public, max-age=86400');
  res.type('jpg');
  res.sendFile(emailLogoPath);
});

// Slim HARX banner (1120x239, ~17 KB) for campaign e-mails.
const bannerPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'harx-email-banner.jpg');
// Mot-symbole NOMAD des e-mails de l'app (482x52 @3x) : URL distante de l'image intégrée cid:nomad-wordmark.
const nomadWordmarkPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'nomad-wordmark-email.png');
app.get('/email/nomad-wordmark.png', (_req, res) => {
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Cache-Control', 'public, max-age=86400');
  res.type('png');
  res.sendFile(nomadWordmarkPath);
});

// Mot-symbole EXPAT des e-mails du quiz (447x52 @3x).
const expatWordmarkPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'expat-wordmark-email.png');
app.get('/email/expat-wordmark.png', (_req, res) => {
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Cache-Control', 'public, max-age=86400');
  res.type('png');
  res.sendFile(expatWordmarkPath);
});

app.get('/email/harx-banner.jpg', (_req, res) => {
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Cache-Control', 'public, max-age=86400');
  res.type('jpg');
  res.sendFile(bannerPath);
});

app.use(helmet());
app.use(express.json());

// Health Check (excluded from rate limiting)
app.get('/', (req, res) => {
  res.status(200).json({ status: 'OK', message: 'Server is running' });
});

// Global soft limit for the rest of the API. Login and signup are not counted
// here: a busy shared IP was filling this bucket and blocking /api/auth with 429
// before the password was checked. Auth abuse stays on authLimiter.
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.RATE_LIMIT_GLOBAL_MAX || 10000),
  standardHeaders: true,
  legacyHeaders: false,
  // With trust proxy = 1 above, req.ip is the real client when X-Forwarded-For is set.
  skip: (req) =>
    req.method === 'OPTIONS' ||
    req.path === '/' ||
    req.path === '/health' ||
    req.path.startsWith('/api/auth'),
});

// Stricter on auth endpoints (register/login/OTP) — per real client IP.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.RATE_LIMIT_AUTH_MAX || 40),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Too many attempts. Please wait a few minutes and try again.',
    code: 'RATE_LIMITED',
  },
});

app.use(globalLimiter);

// Routes
app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/plans', plansRoutes);
app.use('/api/users', userRoutes);
app.use('/api/newsletter', newsletterRoutes);
app.use('/api/country-waitlist', countryWaitlistRoutes);
app.use('/api/quiz', quizRoutes);
app.use('/api/call-center', callCenterRoutes);
app.use('/api/agent-invitations', agentInvitationRoutes);
app.use('/api/company-members', companyMemberRoutes);
app.use('/api/integrations/zoho', zohoWebhookRoutes);

// Error handling
app.use(errorHandler);

// Export app for serverless use
export { app };

// Start Server Logic
console.log('--- STARTUP DEBUG ---');
console.log('PORT:', process.env.PORT);

// Simplified startup logic:
// 1. If PORT is defined (Railway/Heroku/Docker), we MUST listen on it.
// 2. If running directly (node src/index.js), we should listen (defaulting to 5000).
// 3. If Netlify Functions, PORT is usually undefined, and we export 'app' instead.

// Detect if running as main module
const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);
const shouldStartServer = !!process.env.PORT || isMainModule;

console.log('shouldStartServer:', shouldStartServer);

if (shouldStartServer) {
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log('--- SERVER STARTED ---');
    console.log(`Server running on port ${PORT}`);
    console.log('----------------------');
  });
  attachTeamPresence(server);
  // Relances des comptes créés dans l'app (simulation sauf NOMAD_RELANCE_DRY_RUN=false).
  startNomadRelanceJob();
} else {
  console.log('Server not started (Serverless mode or missing PORT).');
}