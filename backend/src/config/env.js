// Every setting the backend reads from the environment, in one place, with
// safe defaults for local work. Production refuses to start without the
// values that matter for security (JWT_SECRET). See backend/.env.example.

const path = require('path');
const dotenv = require('dotenv');

// backend/.env wins over the repo-root .env, so one shared root file can hold
// the common values and a developer can still override them per app.
dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });
dotenv.config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });

const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  // Which deployment this is: development | staging | production. NODE_ENV only
  // says "optimised build or not"; a staging server also runs NODE_ENV=production
  // but must behave differently (test payments allowed, banner, no real emails).
  appEnv: (process.env.APP_ENV || '').toLowerCase(),
  port: Number(process.env.PORT) || 4000,
  mongoUri: process.env.MONGO_URI || '',
  // Only used by the in-memory fallback. Unset = random free port.
  mongoMemoryPort: Number(process.env.MONGO_MEMORY_PORT) || undefined,
  jwtSecret: process.env.JWT_SECRET || '',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '8h',
  corsOrigin: process.env.CORS_ORIGIN || '',
  // Sites allowed to show the app inside an iframe (space separated). Empty =
  // nobody, which blocks clickjacking. Hosted preview tools need their origin here.
  frameAncestors: process.env.FRAME_ANCESTORS || '',
  // Requests per IP per 5 minutes across the whole API (login/payments have
  // their own stricter limits).
  apiRateLimit: Number(process.env.API_RATE_LIMIT) || 1200,
  // Error reporting. Leave empty to only log errors to the console.
  sentryDsn: process.env.SENTRY_DSN || '',
  logLevel: process.env.LOG_LEVEL || 'info',
  // 32-byte key (64 hex chars or base64) used to encrypt integration secrets
  // stored in the database. Required in production once integrations are used.
  encryptionKey: process.env.ENCRYPTION_KEY || '',
  // How long a password-reset link stays valid.
  passwordResetMinutes: Number(process.env.PASSWORD_RESET_MINUTES) || 30,
  runMigrationsOnStart: process.env.RUN_MIGRATIONS_ON_START,
  seedOnStart: process.env.SEED_ON_START,
  reportTimezone: process.env.REPORT_TIMEZONE || 'Asia/Kolkata',

  // ---- SaaS billing ----
  // Razorpay keys from Dashboard > Account & Settings > API keys. Without them
  // payments go through a built-in test gateway (see allowMockPayments).
  razorpayKeyId: process.env.RAZORPAY_KEY_ID || '',
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET || '',
  razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
  allowMockPayments: process.env.ALLOW_MOCK_PAYMENTS,
  // Who we are on the GST invoices we issue to customers.
  sellerName: process.env.SELLER_NAME || 'StockFlow Cloud',
  sellerState: (process.env.SELLER_STATE || 'KA').toUpperCase(),
  sellerGstin: process.env.SELLER_GSTIN || '',
  // Emails that can open the platform owner's screens (all companies, revenue).
  platformAdmins: (process.env.PLATFORM_ADMINS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean),

  // ---- Marketplace apps owned by StockFlow (Stage 7) ----
  // With these set, a customer connects their store with one "Connect with
  // ..." button (OAuth) instead of creating an app themselves. Each is the
  // StockFlow company's own app, registered once with the marketplace. Leave
  // empty and customers can still type in their own app's keys (fine for a
  // single-company, self-hosted install). See docs/integrations/*.md.
  shopifyApiKey: process.env.SHOPIFY_API_KEY || '',
  shopifyApiSecret: process.env.SHOPIFY_API_SECRET || '',
  shopifyScopes: process.env.SHOPIFY_SCOPES || 'read_products,read_inventory,write_inventory,read_locations,read_orders',
  amazonLwaClientId: process.env.AMAZON_LWA_CLIENT_ID || '',
  amazonLwaClientSecret: process.env.AMAZON_LWA_CLIENT_SECRET || '',
  amazonAppId: process.env.AMAZON_SP_APP_ID || '',
  // 'true' while the Amazon app is still in Draft (adds version=beta).
  amazonAppDraft: process.env.AMAZON_SP_APP_DRAFT === 'true',
  flipkartAppId: process.env.FLIPKART_APP_ID || '',
  flipkartAppSecret: process.env.FLIPKART_APP_SECRET || '',
  // Flipkart sandbox apps have their own ID and secret.
  flipkartSandboxAppId: process.env.FLIPKART_SANDBOX_APP_ID || '',
  flipkartSandboxAppSecret: process.env.FLIPKART_SANDBOX_APP_SECRET || '',

  // ---- Emails to customers (reminders, receipts, logins) ----
  // Any SMTP server works: Gmail / Google Workspace (with an app password),
  // Zoho Mail, Brevo, Amazon SES... Without SMTP_HOST nothing leaves the
  // server - emails are only saved and shown on the Platform page.
  smtpHost: process.env.SMTP_HOST || '',
  smtpPort: Number(process.env.SMTP_PORT) || 587,
  smtpSecure: process.env.SMTP_SECURE,
  smtpUser: process.env.SMTP_USER || '',
  smtpPass: process.env.SMTP_PASS || '',
  mailFrom: process.env.MAIL_FROM || '',
  mailReplyTo: process.env.MAIL_REPLY_TO || '',
  // Where customers open the app; used for the links inside emails.
  appUrl: (process.env.APP_URL || '').replace(/\/+$/, ''),
  autoReminders: process.env.AUTO_REMINDERS,
  reminderEveryMinutes: Number(process.env.REMINDER_EVERY_MINUTES) || 60,
};

env.isProduction = env.nodeEnv === 'production';
env.isTest = env.nodeEnv === 'test';
if (!env.appEnv) env.appEnv = env.isTest ? 'test' : env.isProduction ? 'production' : 'development';
if (!['development', 'test', 'staging', 'production'].includes(env.appEnv)) {
  throw new Error(`APP_ENV must be development, staging or production (got "${env.appEnv}")`);
}
// The real, customer-facing deployment. Stricter than "NODE_ENV=production".
env.isLive = env.appEnv === 'production';

if (!env.jwtSecret) {
  if (env.isProduction) {
    throw new Error('JWT_SECRET must be set in production');
  }
  env.jwtSecret = 'local-development-secret-do-not-use-in-production';
}

// Locally the seeded owner account opens the Platform page, so the screens
// are there to look at. Production must list its owners explicitly.
if (!env.platformAdmins.length && !env.isProduction && process.env.PLATFORM_ADMINS === undefined) {
  env.platformAdmins = ['owner@stockflow.dev'];
}

// Free test payments are fine locally, in tests and on staging - never on the
// live server. Asking for them there is a configuration mistake, so we refuse
// to start rather than quietly give plans away.
if (env.isLive && env.allowMockPayments === 'true') {
  throw new Error('ALLOW_MOCK_PAYMENTS=true is not allowed when APP_ENV=production. Use APP_ENV=staging for a test server.');
}
// The in-memory database forgets everything on restart. Fine for a demo or
// staging preview; on the live service it would wipe every customer's data.
if (env.isLive && !env.mongoUri) {
  throw new Error('MONGO_URI must be set when APP_ENV=production - the in-memory database loses all data on restart.');
}
env.paymentProvider = env.razorpayKeyId && env.razorpayKeySecret ? 'razorpay' : 'mock';
env.mockPaymentsEnabled = env.paymentProvider === 'mock' && !env.isLive
  && (env.allowMockPayments === 'true' || !env.isProduction);

if (env.isLive && env.encryptionKey === '') {
  // Not fatal yet: nothing is encrypted until an integration is connected, and
  // the integration screens refuse to save secrets without a key.
  console.warn('[env] ENCRYPTION_KEY is not set - integrations cannot store credentials until it is.');
}

// Port 465 talks TLS from the first byte; 587 upgrades with STARTTLS.
env.smtpSecure = env.smtpSecure === undefined || env.smtpSecure === '' ? env.smtpPort === 465 : env.smtpSecure === 'true';
env.mailFrom = env.mailFrom || (env.smtpUser ? `${env.sellerName} <${env.smtpUser}>` : `${env.sellerName} <no-reply@stockflow.local>`);
env.appUrl = env.appUrl || (env.isProduction ? `http://localhost:${env.port}` : 'http://localhost:5173');
// Session cookie SameSite. Keep `strict` (the default) for a normal install.
// `none` is only for showing the app inside another site's iframe (a hosted
// preview tool, together with FRAME_ANCESTORS). Browsers only accept it over
// https, so APP_URL must be https; the cookie is then also `Partitioned`, so it
// exists only inside that one embedding site.
env.sessionCookieSameSite = (process.env.SESSION_COOKIE_SAMESITE || 'strict').trim().toLowerCase();
if (!['strict', 'lax', 'none'].includes(env.sessionCookieSameSite)) {
  throw new Error(`SESSION_COOKIE_SAMESITE must be strict, lax or none (got "${process.env.SESSION_COOKIE_SAMESITE}")`);
}
if (env.sessionCookieSameSite === 'none' && !env.appUrl.startsWith('https://')) {
  throw new Error('SESSION_COOKIE_SAMESITE=none needs an https APP_URL - browsers reject SameSite=None cookies without Secure.');
}
// Reminders run by themselves unless switched off - and never inside tests,
// which call the job directly with a fixed clock.
env.autoRemindersEnabled = !env.isTest && env.autoReminders !== 'false';
// Background job worker (queues/). Off in tests, which drain the queue by hand.
env.jobWorkerEnabled = !env.isTest && process.env.JOB_WORKER !== 'false';
env.migrationsOnStartEnabled = !env.isTest && env.runMigrationsOnStart !== 'false';

module.exports = env;
