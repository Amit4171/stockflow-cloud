// Sign-up, login, token checks and disabled accounts.

const { useDatabase } = require('../helpers/db');
const request = require('supertest');
const { app, api, createUser } = require('../helpers/factory');
const { User } = require('../../backend/src/models');

useDatabase();

describe('authentication', () => {
  test('every sign-up creates its own company with the person as admin', async () => {
    const first = await api().post('/api/auth/register').send({ name: 'Asha', email: 'asha@test.dev', password: 'Password@123', companyName: 'Asha Fabricators' });
    expect(first.status).toBe(201);
    expect(first.body.data.user.role).toBe('admin');
    expect(first.body.data.user.passwordHash).toBeUndefined();

    // Signing up never drops you into somebody else's company.
    const second = await api().post('/api/auth/register').send({ name: 'Ravi', email: 'ravi@test.dev', password: 'Password@123' });
    expect(second.body.data.user.role).toBe('admin');
    expect(second.body.data.user.tenant).not.toBe(first.body.data.user.tenant);

    const me = await api(second.body.data.token).get('/api/auth/me');
    expect(me.body.data.company.name).toBe("Ravi's company");
  });

  test('duplicate email is rejected regardless of case', async () => {
    await api().post('/api/auth/register').send({ name: 'Asha', email: 'asha@test.dev', password: 'Password@123' });
    const res = await api().post('/api/auth/register').send({ name: 'Asha 2', email: 'ASHA@test.dev', password: 'Password@123' });
    expect(res.status).toBe(409);
  });

  test('login returns a token that works on protected routes', async () => {
    await createUser({ email: 'login@test.dev', password: 'Password@123' });
    const res = await api().post('/api/auth/login').send({ email: 'login@test.dev', password: 'Password@123' });
    expect(res.status).toBe(200);

    const me = await api(res.body.data.token).get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.data.user.email).toBe('login@test.dev');
  });

  test('wrong password and unknown email give the same 401', async () => {
    await createUser({ email: 'login@test.dev', password: 'Password@123' });
    const wrong = await api().post('/api/auth/login').send({ email: 'login@test.dev', password: 'nope-nope' });
    const unknown = await api().post('/api/auth/login').send({ email: 'ghost@test.dev', password: 'nope-nope' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
  });

  test('missing, malformed and forged tokens are rejected', async () => {
    expect((await api().get('/api/products')).status).toBe(401);
    expect((await api('not-a-jwt').get('/api/products')).status).toBe(401);
    const forged = require('jsonwebtoken').sign({ sub: '507f1f77bcf86cd799439011' }, 'some-other-secret');
    expect((await api(forged).get('/api/products')).status).toBe(401);
  });

  test('X-Access-Token works when a proxy strips the Authorization header', async () => {
    const { token } = await createUser({ role: 'admin' });
    const viaHeader = await request(app).get('/api/auth/me').set('X-Access-Token', token);
    expect(viaHeader.status).toBe(200);
    // same validation applies - it is not a way around the JWT check
    expect((await request(app).get('/api/auth/me').set('X-Access-Token', 'not-a-jwt')).status).toBe(401);
    const forged = require('jsonwebtoken').sign({ sub: '507f1f77bcf86cd799439011' }, 'some-other-secret');
    expect((await request(app).get('/api/auth/me').set('X-Access-Token', forged)).status).toBe(401);
  });

  test('deactivating a user locks out their existing token immediately', async () => {
    const { user, token } = await createUser({ role: 'manager' });
    expect((await api(token).get('/api/units')).status).toBe(200);
    await User.updateOne({ _id: user._id }, { active: false });
    expect((await api(token).get('/api/units')).status).toBe(401);
  });

  test('validation errors list the offending fields', async () => {
    const res = await api().post('/api/auth/register').send({ name: 'A', email: 'bad', password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    const fields = res.body.error.details.map((d) => d.field);
    expect(fields).toEqual(expect.arrayContaining(['body.name', 'body.email', 'body.password']));
  });

  describe('browser session cookie (Stage 11)', () => {
    const cookieFrom = (res) => (res.headers['set-cookie'] || []).find((c) => c.startsWith('sf_session='));

    test('login sets an HttpOnly, SameSite=Strict cookie on /api that works without a header', async () => {
      await createUser({ email: 'cookie@test.dev', password: 'Password@123' });
      const res = await request(app).post('/api/auth/login').send({ email: 'cookie@test.dev', password: 'Password@123' });
      const cookie = cookieFrom(res);
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Strict/i);
      expect(cookie).toMatch(/Path=\/api/);
      expect(cookie).toMatch(/Max-Age=\d+/);
      const pair = cookie.split(';')[0];
      const me = await request(app).get('/api/auth/me').set('Cookie', pair);
      expect(me.status).toBe(200);
      expect(me.body.data.user.email).toBe('cookie@test.dev');
    });

    test('a write with only the cookie needs the X-Requested-With header (CSRF)', async () => {
      await createUser({ email: 'csrf@test.dev', password: 'Password@123', role: 'admin' });
      const pair = cookieFrom(await request(app).post('/api/auth/login').send({ email: 'csrf@test.dev', password: 'Password@123' })).split(';')[0];
      const forged = await request(app).post('/api/units').set('Cookie', pair).send({ code: 'U9', name: 'Forged' });
      expect(forged.status).toBe(403);
      expect(forged.body.error.code).toBe('CSRF_CHECK_FAILED');
      const ok = await request(app).post('/api/units').set('Cookie', pair).set('X-Requested-With', 'StockFlow').send({ code: 'U9', name: 'From the app' });
      expect(ok.status).toBe(201);
      // A Bearer token (API clients) never needs the header.
      const { token } = (await request(app).post('/api/auth/login').send({ email: 'csrf@test.dev', password: 'Password@123' })).body.data;
      expect((await api(token).post('/api/units').send({ code: 'U8', name: 'Script' })).status).toBe(201);
    });

    test('logout clears the cookie; a password change replaces it and the old one stops working', async () => {
      await createUser({ email: 'rotate@test.dev', password: 'Password@123' });
      const old = cookieFrom(await request(app).post('/api/auth/login').send({ email: 'rotate@test.dev', password: 'Password@123' })).split(';')[0];
      const changed = await request(app).post('/api/auth/change-password').set('Cookie', old).set('X-Requested-With', 'StockFlow')
        .send({ currentPassword: 'Password@123', newPassword: 'NewPassword@456' });
      expect(changed.status).toBe(200);
      const fresh = cookieFrom(changed).split(';')[0];
      expect(fresh).not.toBe(old);
      expect((await request(app).get('/api/auth/me').set('Cookie', old)).status).toBe(401);
      expect((await request(app).get('/api/auth/me').set('Cookie', fresh)).status).toBe(200);

      const out = await request(app).post('/api/auth/logout');
      expect(out.status).toBe(200);
      expect(cookieFrom(out)).toMatch(/sf_session=;|Expires=Thu, 01 Jan 1970/);
    });
  });
});
