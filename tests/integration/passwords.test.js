// Passwords: change, forgot/reset by email, forced change after someone else
// set the password, and old sessions ending when the password changes.

const { useDatabase } = require('../helpers/db');
const { api, createUser } = require('../helpers/factory');
const { User, EmailLog, AuditLog } = require('../../backend/src/models');
const mail = require('../../backend/src/notifications/mail');
const clock = require('../../backend/src/utils/clock');
const { runAsSystem } = require('../../backend/src/security/tenantContext');

useDatabase();

let sendMail;
beforeEach(() => {
  sendMail = jest.fn().mockResolvedValue({ messageId: 'x' });
  mail._setTransport({ sendMail }, { reservedDomains: true });
});
afterEach(() => {
  mail._setTransport(null);
  clock.reset();
});

const login = (email, password) => api().post('/api/auth/login').send({ email, password });

// The reset link only exists in the email that was really sent.
function tokenFromLastResetEmail(to) {
  const msg = sendMail.mock.calls.map(([m]) => m).filter((m) => m.to === to && /reset-password\?token=/.test(m.text)).at(-1);
  return msg && msg.text.match(/token=([\w-]+)/)[1];
}

async function settle() {
  // The "password changed" notice is sent in the background.
  await new Promise((r) => setTimeout(r, 50));
}

describe('change password', () => {
  test('needs the current password, returns a new token and ends older sessions', async () => {
    const { token } = await createUser({ email: 'meera@test.dev', password: 'Password@123' });
    const other = (await login('meera@test.dev', 'Password@123')).body.data.token; // a second device

    const wrong = await api(token).post('/api/auth/change-password').send({ currentPassword: 'nope-nope', newPassword: 'NewPass@456' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe('WRONG_PASSWORD');

    const ok = await api(token).post('/api/auth/change-password').send({ currentPassword: 'Password@123', newPassword: 'NewPass@456' });
    expect(ok.status).toBe(200);
    const fresh = ok.body.data.token;

    expect((await api(fresh).get('/api/auth/me')).status).toBe(200);
    expect((await api(token).get('/api/auth/me')).status).toBe(401);
    expect((await api(other).get('/api/auth/me')).status).toBe(401);

    expect((await login('meera@test.dev', 'Password@123')).status).toBe(401);
    expect((await login('meera@test.dev', 'NewPass@456')).status).toBe(200);

    await settle();
    expect(await EmailLog.exists({ kind: 'password_changed', to: 'meera@test.dev' })).toBeTruthy();
    expect(await AuditLog.exists({ action: 'user.password_changed' })).toBeTruthy();
  });

  test('a new password must be at least 8 characters', async () => {
    const { token } = await createUser({ password: 'Password@123' });
    const res = await api(token).post('/api/auth/change-password').send({ currentPassword: 'Password@123', newPassword: 'short' });
    expect(res.status).toBe(400);
  });
});

describe('forced change after someone else set the password', () => {
  test('a colleague added by the admin must pick their own password before doing anything', async () => {
    const { token: adminToken } = await createUser({ role: 'admin' });
    const created = await api(adminToken).post('/api/users').send({ name: 'Kiran', email: 'kiran@test.dev', password: 'Given@1234', role: 'admin' });
    expect(created.status).toBe(201);

    const session = (await login('kiran@test.dev', 'Given@1234')).body.data;
    expect(session.user.mustChangePassword).toBe(true);

    // Only "who am I" and "change password" work until then.
    const blocked = await api(session.token).get('/api/products');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    expect((await api(session.token).get('/api/auth/me')).status).toBe(200);

    const changed = await api(session.token).post('/api/auth/change-password').send({ currentPassword: 'Given@1234', newPassword: 'MyOwn@5678' });
    expect(changed.status).toBe(200);
    const me = await api(changed.body.data.token).get('/api/auth/me');
    expect(me.body.data.user.mustChangePassword).toBe(false);
    expect((await api(changed.body.data.token).get('/api/products')).status).toBe(200);
  });

  test('when an admin resets a colleague\'s password, the colleague is signed out and must change it', async () => {
    const { token: adminToken } = await createUser({ role: 'admin' });
    const { user, token } = await createUser({ role: 'viewer', email: 'viewer@test.dev', password: 'Password@123' });
    const res = await api(adminToken).patch(`/api/users/${user._id}`).send({ password: 'Temp@12345' });
    expect(res.status).toBe(200);

    expect((await api(token).get('/api/auth/me')).status).toBe(401);
    const again = (await login('viewer@test.dev', 'Temp@12345')).body.data;
    expect(again.user.mustChangePassword).toBe(true);
  });
});

describe('forgot password', () => {
  test('emails a one-time link; the saved copy hides it; the link sets a new password once', async () => {
    const { token: oldToken } = await createUser({ email: 'ravi@test.dev', password: 'Password@123' });

    const res = await api().post('/api/auth/forgot-password').send({ email: 'RAVI@test.dev' });
    expect(res.status).toBe(200);
    const resetToken = tokenFromLastResetEmail('ravi@test.dev');
    expect(resetToken).toBeTruthy();

    // Only a hash is stored, and our email log never shows the link's token.
    const stored = await runAsSystem(() => User.findOne({ email: 'ravi@test.dev' }).select('+passwordReset').lean());
    expect(stored.passwordReset.tokenHash).toBeTruthy();
    expect(stored.passwordReset.tokenHash).not.toBe(resetToken);
    const log = await EmailLog.findOne({ kind: 'password_reset' }).lean();
    expect(log.text).not.toContain(resetToken);

    const done = await api().post('/api/auth/reset-password').send({ token: resetToken, password: 'Fresh@7890' });
    expect(done.status).toBe(200);
    expect((await login('ravi@test.dev', 'Fresh@7890')).status).toBe(200);
    expect((await api(oldToken).get('/api/auth/me')).status).toBe(401);

    // Used once - the same link can't be used again.
    const reuse = await api().post('/api/auth/reset-password').send({ token: resetToken, password: 'Again@7890' });
    expect(reuse.status).toBe(400);
    expect(reuse.body.error.code).toBe('RESET_TOKEN_INVALID');
    await settle();
  });

  test('gives the same answer for an unknown email and sends nothing', async () => {
    await createUser({ email: 'known@test.dev' });
    const known = await api().post('/api/auth/forgot-password').send({ email: 'known@test.dev' });
    const unknown = await api().post('/api/auth/forgot-password').send({ email: 'nobody@test.dev' });
    expect(unknown.status).toBe(known.status);
    expect(unknown.body).toEqual(known.body);
    expect(sendMail.mock.calls.filter(([m]) => m.to === 'nobody@test.dev')).toHaveLength(0);
  });

  test('an expired or made-up link is refused', async () => {
    await createUser({ email: 'late@test.dev' });
    await api().post('/api/auth/forgot-password').send({ email: 'late@test.dev' });
    const resetToken = tokenFromLastResetEmail('late@test.dev');

    clock.set(new Date(Date.now() + 31 * 60000)); // links last 30 minutes
    const expired = await api().post('/api/auth/reset-password').send({ token: resetToken, password: 'Fresh@7890' });
    expect(expired.status).toBe(400);
    expect(expired.body.error.code).toBe('RESET_TOKEN_INVALID');

    clock.reset();
    const fake = await api().post('/api/auth/reset-password').send({ token: 'a'.repeat(43), password: 'Fresh@7890' });
    expect(fake.status).toBe(400);
    expect((await login('late@test.dev', 'Password@123')).status).toBe(200);
  });

  test('a disabled account can\'t reset its way back in', async () => {
    const { user } = await createUser({ email: 'gone@test.dev' });
    await User.updateOne({ _id: user._id }, { active: false });
    await api().post('/api/auth/forgot-password').send({ email: 'gone@test.dev' });
    expect(tokenFromLastResetEmail('gone@test.dev')).toBeUndefined();
  });
});
