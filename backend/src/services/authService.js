// Sign-up (creates the company on a trial and its first admin), login,
// password hashing and JWT signing/verification.

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const { User, Tenant } = require('../models');
const stockPolicy = require('../inventory/stockPolicy');
const AppError = require('../utils/AppError');
const clock = require('../utils/clock');
const { TRIAL_DAYS, TRIAL_PLAN } = require('../config/pricing');
const { runAsSystem, withTenant } = require('../security/tenantContext');
const { runInTransaction } = require('../utils/transaction');
const audit = require('./auditService');
const mail = require('../notifications/mail');
const { render } = require('../notifications/mail/templates');
const { randomToken, sha256 } = require('../security/crypto');

const SALT_ROUNDS = 10;

const hashPassword = (plain) => bcrypt.hash(plain, SALT_ROUNDS);

// Millisecond stamp of the last password change (0 = never changed). Exact,
// unlike the token's `iat`, which is rounded to whole seconds.
const passwordVersion = (user) => (user.passwordChangedAt ? new Date(user.passwordChangedAt).getTime() : 0);

function signToken(user) {
  // Only the id and password version go in the token. Role and unit access are
  // re-read from the database on every request so revoking access is immediate.
  return jwt.sign({ sub: String(user._id), pwv: passwordVersion(user) }, env.jwtSecret, { expiresIn: env.jwtExpiresIn });
}

// Sign-up creates a new company on a free trial of the Growth plan, with the
// person signing up as its admin. Colleagues are added later by that admin
// from the Users page - there is no way to sign up *into* someone's company.
async function register({ name, email, password, companyName, state = 'KA', gstin }) {
  const existing = await runAsSystem(() => User.exists({ email: email.toLowerCase() }));
  if (existing) throw AppError.conflict('An account with this email already exists', 'EMAIL_TAKEN');

  const passwordHash = await hashPassword(password);
  const trialEndsAt = new Date(clock.now().getTime() + TRIAL_DAYS * 86400000);

  const { user } = await runInTransaction(async (session) => {
    const [tenant] = await Tenant.create([{
      name: companyName || `${name}'s company`,
      state,
      gstin: gstin || undefined,
      contactEmail: email,
      subscription: { status: 'trialing', plan: TRIAL_PLAN, trialEndsAt },
      settings: { stockPolicy: { ...stockPolicy.NEW_COMPANY } },
    }], { session });

    return withTenant(tenant._id, async () => {
      const [created] = await User.create([{ name, email, passwordHash, role: 'admin' }], { session });
      await audit.record({ user: created, action: 'user.register', entity: 'User', entityId: created._id, summary: `${created.email} signed up ${tenant.name}`, session });
      return { user: created };
    });
  });

  return { user, token: signToken(user) };
}

async function login({ email, password }) {
  // Emails are unique across all companies, so the email alone finds the company.
  const user = await runAsSystem(() => User.findOne({ email: email.toLowerCase() }).select('+passwordHash'));
  const ok = user && user.active && (await bcrypt.compare(password, user.passwordHash));
  if (!ok) throw AppError.unauthorized('Invalid email or password');

  user.lastLoginAt = new Date();
  await withTenant(user.tenant, () => user.save());

  return { user, token: signToken(user) };
}

// ---- Passwords ----

// Marks the password as changed "now". Any token issued before this second is
// rejected by middleware/auth.js, which logs out every other session.
function applyNewPassword(user, passwordHash) {
  user.passwordHash = passwordHash;
  user.passwordChangedAt = new Date(); // real time, not the test clock: it is the token version
  user.mustChangePassword = false;
  user.passwordReset = undefined;
}

// Logged-in user changes their own password. Returns a fresh token so the
// session they are using right now carries on.
async function changePassword(userId, { currentPassword, newPassword }) {
  const user = await User.findById(userId).select('+passwordHash');
  if (!user) throw AppError.unauthorized();
  if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
    throw AppError.badRequest('Current password is not correct', 'WRONG_PASSWORD');
  }
  applyNewPassword(user, await hashPassword(newPassword));
  await user.save();
  await audit.record({ user, action: 'user.password_changed', entity: 'User', entityId: user._id, summary: `${user.email} changed their password` });
  notifyPasswordChanged(user);
  return { user, token: signToken(user) };
}

// Always answers the same way, whether or not the email exists, so this form
// can't be used to find out who has an account.
async function requestPasswordReset({ email }) {
  const user = await runAsSystem(() => User.findOne({ email: email.toLowerCase(), active: true }).lean());
  if (!user) return;

  const token = randomToken();
  const expiresAt = new Date(clock.now().getTime() + env.passwordResetMinutes * 60000);
  await runAsSystem(() => User.updateOne({ _id: user._id }, { passwordReset: { tokenHash: sha256(token), expiresAt } }));

  const link = `${env.appUrl}/reset-password?token=${token}`;
  const { subject, text } = render('password_reset', { contactName: user.name, email: user.email, link, minutes: env.passwordResetMinutes });
  await mail.send({ tenant: user.tenant, kind: 'password_reset', to: user.email, subject, text, trigger: 'event', redact: [token] });
}

async function resetPassword({ token, password }) {
  const user = await runAsSystem(() => User.findOne({ 'passwordReset.tokenHash': sha256(token) }).select('+passwordReset +passwordHash'));
  if (!user || !user.active || !user.passwordReset?.expiresAt || user.passwordReset.expiresAt < clock.now()) {
    throw AppError.badRequest('This reset link is invalid or has expired. Ask for a new one.', 'RESET_TOKEN_INVALID');
  }
  applyNewPassword(user, await hashPassword(password));
  await withTenant(user.tenant, async () => {
    await user.save();
    await audit.record({ user, action: 'user.password_reset', entity: 'User', entityId: user._id, summary: `${user.email} reset their password by email` });
  });
  notifyPasswordChanged(user);
  return { user };
}

// A heads-up to the account owner. Sent in the background: the password change
// itself must never fail because a mail server is slow.
function notifyPasswordChanged(user) {
  const { subject, text } = render('password_changed', { contactName: user.name, email: user.email });
  mail.send({ tenant: user.tenant, kind: 'password_changed', to: user.email, subject, text, trigger: 'event' })
    .catch((err) => { if (!env.isTest) console.error('[mail] password-changed notice failed:', err.message); });
}

function verifyToken(token) {
  try {
    return jwt.verify(token, env.jwtSecret);
  } catch {
    throw AppError.unauthorized('Session expired or invalid, please sign in again');
  }
}

module.exports = {
  passwordVersion,
  register, login, verifyToken, signToken, hashPassword,
  changePassword, requestPasswordReset, resetPassword, applyNewPassword,
};
