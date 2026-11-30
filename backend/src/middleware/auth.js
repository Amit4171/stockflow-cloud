// Request guards used by routes/index.js:
//   authenticate        - who is calling, and which company the request runs in
//   authorize           - does the user's role allow this action
//   requireModule       - does the company's plan include this module (402 if not)
//   requireAnyModule    - ... at least one of these modules
//   writeGuard          - lapsed/suspended accounts become read-only
//   requirePlatformAdmin- StockFlow team screens only
// Removing or reordering these weakens tenant isolation - change with care.

const { User, Tenant } = require('../models');
const AppError = require('../utils/AppError');
const sessionCookie = require('../security/sessionCookie');
const { verifyToken, passwordVersion } = require('../services/authService');
const { hasPermission } = require('../config/permissions');
const { withTenant, runAsSystem } = require('../security/tenantContext');
const { evaluate, planRequiredError } = require('../billing/entitlementService');
const { isPlatformAdmin } = require('../services/platformService');
const { withBrandUnits } = require('../services/accessService');
const priceBook = require('../billing/priceBook');

// Standard "Authorization: Bearer <token>", with X-Access-Token as a fallback.
// Some reverse proxies (hosted previews, corporate gateways) strip or replace
// the Authorization header before it reaches us.
// API clients send the token in a header; the web app's browser sends the
// session cookie (security/sessionCookie.js), which on writes also needs the
// anti-CSRF header.
function readToken(req) {
  const [scheme, bearer] = (req.headers.authorization || '').split(' ');
  if (scheme === 'Bearer' && bearer) return bearer;
  if (req.headers['x-access-token']) return req.headers['x-access-token'];
  const fromCookie = sessionCookie.read(req);
  if (!fromCookie) return null;
  if (!sessionCookie.csrfOk(req)) {
    throw AppError.forbidden('This request did not come from the StockFlow app. Reload the page and try again.', 'CSRF_CHECK_FAILED');
  }
  return fromCookie;
}

const PASSWORD_CHANGE_ALLOWED = new Set(['GET /auth/me', 'POST /auth/change-password']);

// Works out who is calling and which company they belong to, then runs the
// rest of the request inside that company's context. From here on every
// mongoose query is automatically limited to this company's data.
async function authenticate(req, _res, next) {
  const token = readToken(req);
  if (!token) throw AppError.unauthorized();

  const payload = verifyToken(token);
  const user = await runAsSystem(() => User.findById(payload.sub).lean());
  if (!user || !user.active) throw AppError.unauthorized('Account not found or disabled');
  // Each token carries the password version it was issued under (pwv). After a
  // password change the version moves on and every older token stops working.
  // Tokens from before this existed have no pwv and match a user who has never
  // changed password (version 0).
  if ((payload.pwv ?? 0) !== passwordVersion(user)) {
    throw AppError.unauthorized('Your password was changed. Please sign in again.');
  }
  // Someone else chose this password: nothing but "change it" until the user does.
  if (user.mustChangePassword && !PASSWORD_CHANGE_ALLOWED.has(`${req.method} ${req.path}`)) {
    throw AppError.forbidden('Please choose a new password before continuing', 'PASSWORD_CHANGE_REQUIRED');
  }
  const tenant = await Tenant.findById(user.tenant).lean();
  if (!tenant) throw AppError.unauthorized('Company account not found');
  // Picks up a price book another server published (at most one check a minute).
  await priceBook.refreshIfStale();

  // Units reached through a brand count as the user's units for this request.
  req.user = await withBrandUnits(user);
  req.tenant = tenant;
  // Re-evaluated on every request: a payment, a lapsed trial or a downgrade
  // takes effect on the very next click, with no re-login.
  req.entitlement = evaluate(tenant);
  withTenant(tenant._id, () => next());
}

const authorize = (permission) => (req, _res, next) => {
  if (!hasPermission(req.user.role, permission)) {
    throw AppError.forbidden(`Your role (${req.user.role}) cannot perform this action`);
  }
  next();
};

// Blocks a route unless the company's package includes the module(s) (402).
const requireModule = (...modules) => (req, _res, next) => {
  const missing = modules.find((m) => !req.entitlement.modules.includes(m));
  if (missing) throw planRequiredError(req.entitlement, missing);
  next();
};

// Any one of the modules is enough (suppliers serve purchasing and job work).
const requireAnyModule = (...modules) => (req, _res, next) => {
  if (!modules.some((m) => req.entitlement.modules.includes(m))) throw planRequiredError(req.entitlement, modules[0]);
  next();
};

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// Things a lapsed account must still be able to do: get back in good standing
// (billing) and shrink to fit a smaller plan (deactivate units/users).
function allowedWhileReadOnly(req) {
  if (req.path.startsWith('/billing/')) return true;
  return req.method === 'PATCH' && /^\/(units|users)\/[^/]+$/.test(req.path)
    && req.body?.active === false && Object.keys(req.body).length === 1;
}

// An expired or suspended company keeps full read access to its data - it is
// their data - but can't record new transactions until it pays.
function writeGuard(req, _res, next) {
  if (req.entitlement.readOnly && !READ_METHODS.has(req.method) && !allowedWhileReadOnly(req)) {
    const msg = req.entitlement.state === 'suspended'
      ? 'This account is suspended. Please contact support.'
      : 'Your subscription has ended, so the account is read-only. Renew from the Billing page to continue - all your data is safe.';
    throw AppError.paymentRequired(msg, 'SUBSCRIPTION_INACTIVE', { state: req.entitlement.state });
  }
  next();
}

function requirePlatformAdmin(req, _res, next) {
  if (!isPlatformAdmin(req.user)) throw AppError.forbidden('Only the StockFlow team can open this page');
  next();
}

module.exports = { authenticate, authorize, requireModule, requireAnyModule, writeGuard, requirePlatformAdmin, readToken };
