// HTTP layer for sign-up, login and "who am I". Business rules live in
// services/authService.js; this file only shapes the request and response.

const authService = require('../services/authService');
const { BusinessUnit } = require('../models');
const { isPlatformAdmin } = require('../services/platformService');
const reminders = require('../billing/reminderService');
const sessionCookie = require('../security/sessionCookie');

async function register(req, res) {
  const { user, token } = await authService.register(req.valid.body);
  // The web app uses the cookie; the token in the body is for API clients.
  sessionCookie.set(res, token);
  res.status(201).json({ data: { user, token } });
  reminders.inBackground(reminders.welcome({ tenantId: user.tenant, name: user.name, email: user.email }), 'welcome email');
}

async function login(req, res) {
  const { user, token } = await authService.login(req.valid.body);
  sessionCookie.set(res, token);
  res.json({ data: { user, token } });
}

// Ends the browser session. Public, so it also works with an expired token.
// A token held by an API client stays valid until it expires or the password
// changes.
function logout(_req, res) {
  sessionCookie.clear(res);
  res.json({ data: { message: 'Signed out' } });
}

async function me(req, res) {
  const filter = req.user.role === 'admin' ? { active: true } : { _id: { $in: req.user.units }, active: true };
  const units = await BusinessUnit.find(filter).select('code name type').sort({ code: 1 }).lean();
  // Never send the password hash back, even though the client ignores it.
  const user = Object.fromEntries(Object.entries(req.user).filter(([k]) => k !== 'passwordHash'));
  // The client uses `subscription` to hide modules the plan doesn't include
  // and to show trial / renewal banners. The server enforces it regardless.
  res.json({
    data: {
      user: { ...user, platformAdmin: isPlatformAdmin(req.user) },
      units,
      company: { _id: req.tenant._id, name: req.tenant.name, state: req.tenant.state, internal: Boolean(req.tenant.internal) },
      subscription: req.entitlement,
    },
  });
}

async function changePassword(req, res) {
  const { token } = await authService.changePassword(req.user._id, req.valid.body);
  // Every older token (and so the old cookie) stopped working; hand out the new one.
  sessionCookie.set(res, token);
  res.json({ data: { token } });
}

async function forgotPassword(req, res) {
  await authService.requestPasswordReset(req.valid.body);
  res.json({ data: { message: 'If an account exists for that email, a reset link is on its way.' } });
}

async function resetPassword(req, res) {
  await authService.resetPassword(req.valid.body);
  res.json({ data: { message: 'Password updated. You can sign in now.' } });
}

module.exports = { register, login, logout, me, changePassword, forgotPassword, resetPassword };
