// "Connect with Shopify / Amazon / Flipkart" (Stage 7): the provider-consent
// flow a multi-company service needs. The providers' servers are replaced
// by a stubbed fetch that checks every request we make; everything on our
// side (state, cookie, redirects, encryption, audit) is the real code.

const crypto = require('crypto');
const request = require('supertest');
const { useDatabase } = require('../helpers/db');
const { app, api, twoUnitWorld } = require('../helpers/factory');
const env = require('../../backend/src/config/env');
const clock = require('../../backend/src/utils/clock');
const { IntegrationConnection, AuditLog, ExternalItem, ExternalItemLink } = require('../../backend/src/models');
const { decrypt } = require('../../backend/src/security/crypto');
const queue = require('../../backend/src/queues');
const jobs = require('../../backend/src/jobs');

useDatabase();

const PLATFORM = {
  shopifyApiKey: 'sf-shopify-key', shopifyApiSecret: 'sf-shopify-secret',
  amazonAppId: 'amzn1.sellerapps.app.sf', amazonLwaClientId: 'amzn1.application-oa2-client.sf', amazonLwaClientSecret: 'sf-lwa-secret', amazonAppDraft: true,
  flipkartSandboxAppId: 'sf-fk-sandbox', flipkartSandboxAppSecret: 'sf-fk-sandbox-secret', flipkartAppId: 'sf-fk', flipkartAppSecret: 'sf-fk-secret',
};

describe('Connect with ... (OAuth)', () => {
  let w;
  let saved;
  let fetchSpy;
  let calls;
  const admin = () => api(w.admin.token);
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  beforeAll(() => {
    jobs.registerAll();
    saved = Object.fromEntries(Object.keys(PLATFORM).map((k) => [k, env[k]]));
    Object.assign(env, PLATFORM);
  });
  afterAll(() => Object.assign(env, saved));

  beforeEach(async () => {
    w = await twoUnitWorld();
    calls = [];
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      calls.push({ url: String(url), init });
      const u = new URL(String(url));
      if (u.pathname === '/admin/oauth/access_token') return json({ access_token: 'shpca_offline_token', scope: 'read_products,write_inventory,read_locations,read_orders' });
      if (u.hostname === 'api.amazon.com') return json({ access_token: 'Atza|x', token_type: 'bearer', expires_in: 3600, refresh_token: 'Atzr|seller-refresh' });
      if (u.pathname === '/oauth-service/oauth/token') return json({ access_token: 'fk-access', token_type: 'bearer', refresh_token: 'fk-refresh', expires_in: 5183999, scope: 'Seller_Api', refresh_token_expires_in: 15552000 });
      return json({ error: 'unexpected' }, 404);
    });
  });
  afterEach(() => {
    fetchSpy.mockRestore();
    clock.reset();
  });

  const connection = async (provider, body = {}) => (await admin().post('/api/integrations').send({ provider, name: provider, units: [w.u1._id], mode: 'live', ...body }).expect(201)).body.data;
  // Press the button (the logged-in answer sets the cookie), then follow
  // /begin like that browser; returns the state, the provider address, the
  // begin address and the cookie.
  async function begin(conn) {
    const start = await admin().post(`/api/integrations/${conn._id}/oauth/start`).expect(200);
    const setCookie = start.headers['set-cookie'][0];
    const cookie = setCookie.split(';')[0];
    const beginUrl = new URL(start.body.data.url);
    expect(beginUrl.pathname).toBe(`/api/oauth/${conn.provider}/begin`);
    const res = await request(app).get(beginUrl.pathname + beginUrl.search).set('Cookie', cookie).expect(302);
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    return { state: beginUrl.searchParams.get('state'), to: new URL(res.headers.location), beginPath: beginUrl.pathname + beginUrl.search, cookie, setCookie };
  }
  const landing = (res) => new URL(res.headers.location);
  const shopifyHmac = (q) => crypto.createHmac('sha256', PLATFORM.shopifyApiSecret).update(Object.keys(q).sort().map((k) => `${k}=${q[k]}`).join('&')).digest('hex');

  test('Shopify: consent, signed reply, offline token stored encrypted, single use', async () => {
    const conn = await connection('shopify', { account: 'demo-shop.myshopify.com' });
    expect(conn.configuration.missing.join()).toContain('Connect with Shopify');
    const { state, to, setCookie, cookie } = await begin(conn);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Path=\/api\/oauth/);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(to.origin + to.pathname).toBe('https://demo-shop.myshopify.com/admin/oauth/authorize');
    expect(Object.fromEntries(to.searchParams)).toEqual({ client_id: 'sf-shopify-key', scope: env.shopifyScopes, redirect_uri: `${env.appUrl}/api/oauth/shopify/callback`, state });

    // A reply without Shopify's signature is refused.
    const forged = { code: 'c1', shop: 'demo-shop.myshopify.com', state, timestamp: '1794500000' };
    const bad = await request(app).get('/api/oauth/shopify/callback').query({ ...forged, hmac: 'f'.repeat(64) }).set('Cookie', cookie).expect(302);
    expect(landing(bad).searchParams.get('oauth')).toBe('failed');
    expect(landing(bad).searchParams.get('reason')).toMatch(/signature/);

    // The state is used up even by the failed attempt: start again.
    const again = await begin(conn);
    const q = { code: 'c2', host: 'YWRtaW4uc2hvcGlmeS5jb20', shop: 'demo-shop.myshopify.com', state: again.state, timestamp: '1794500000' };
    const ok = await request(app).get('/api/oauth/shopify/callback').query({ ...q, hmac: shopifyHmac(q) }).set('Cookie', again.cookie).expect(302);
    expect(landing(ok).pathname).toBe(`/integrations/${conn._id}`);
    expect(landing(ok).searchParams.get('oauth')).toBe('connected');
    const exchange = calls.find((c) => c.url === 'https://demo-shop.myshopify.com/admin/oauth/access_token');
    expect(JSON.parse(exchange.init.body)).toEqual({ client_id: 'sf-shopify-key', client_secret: 'sf-shopify-secret', code: 'c2' });

    const raw = await IntegrationConnection.findById(conn._id).lean();
    expect(raw.credentials.accessToken).not.toContain('shpca_');
    expect(decrypt(raw.credentials.accessToken)).toBe('shpca_offline_token');
    expect(raw.oauth.stateHash).toBeUndefined();
    const shown = (await admin().get(`/api/integrations/${conn._id}`).expect(200)).body.data;
    expect(shown.configuration).toEqual({ ready: true, missing: [] });
    expect(shown.oauth).toMatchObject({ connectedAt: expect.any(String), waiting: false });
    expect(JSON.stringify(shown)).not.toContain('shpca_offline_token');
    expect(await AuditLog.countDocuments({ action: 'integration.credentials', entityId: conn._id })).toBe(1);

    // Replaying the same reply does nothing.
    const replay = await request(app).get('/api/oauth/shopify/callback').query({ ...q, hmac: shopifyHmac(q) }).expect(302);
    expect(landing(replay).searchParams.get('reason')).toMatch(/already used/);
    await queue.drain();
  });

  test('Shopify: a reply for a different shop is refused', async () => {
    const conn = await connection('shopify', { account: 'demo-shop.myshopify.com' });
    const { state, cookie } = await begin(conn);
    const q = { code: 'c', shop: 'other-shop.myshopify.com', state, timestamp: '1' };
    const res = await request(app).get('/api/oauth/shopify/callback').query({ ...q, hmac: shopifyHmac(q) }).set('Cookie', cookie).expect(302);
    expect(landing(res).searchParams.get('reason')).toMatch(/other-shop/);
    expect(calls).toHaveLength(0);
  });

  test('Amazon: consent in the marketplace\'s Seller Central, the log-in hop, then a refresh token', async () => {
    const conn = await connection('amazon');
    // The seller id arrives with the approval, so it is not asked for first.
    expect(conn.configuration.missing).toEqual(['"Connect with Amazon", or your own app\'s keys, refresh token and Seller ID']);
    const { state, to, cookie } = await begin(conn);
    expect(to.origin + to.pathname).toBe('https://sellercentral.amazon.in/apps/authorize/consent');
    expect(Object.fromEntries(to.searchParams)).toEqual({ application_id: 'amzn1.sellerapps.app.sf', state, version: 'beta' });

    // Amazon's log-in step: only Amazon addresses are followed, and only
    // with our cookie.
    const login = { amazon_callback_uri: 'https://sellercentral.amazon.in/apps/authorize/confirm/amzn1.sellerapps.app.sf', amazon_state: 'amz-state', selling_partner_id: 'A3SELLER' };
    const evil = await request(app).get('/api/oauth/amazon/login').query({ ...login, amazon_callback_uri: 'https://evil.example.com/steal' }).set('Cookie', cookie).expect(302);
    expect(landing(evil).origin).toBe(new URL(env.appUrl).origin);
    expect(landing(evil).searchParams.get('oauth')).toBe('failed');
    const noCookie = await request(app).get('/api/oauth/amazon/login').query(login).expect(302);
    expect(landing(noCookie).searchParams.get('reason')).toMatch(/Start from StockFlow/);
    const hop = await request(app).get('/api/oauth/amazon/login').query(login).set('Cookie', cookie).expect(302);
    const back = landing(hop);
    expect(back.origin + back.pathname).toBe(login.amazon_callback_uri);
    expect(Object.fromEntries(back.searchParams)).toEqual({ redirect_uri: `${env.appUrl}/api/oauth/amazon/callback`, amazon_state: 'amz-state', state, version: 'beta' });

    const done = await request(app).get('/api/oauth/amazon/callback').query({ state, selling_partner_id: 'A3SELLER', spapi_oauth_code: 'ANcode' }).set('Cookie', cookie).expect(302);
    expect(landing(done).searchParams.get('oauth')).toBe('connected');
    const lwa = calls.find((c) => c.url === 'https://api.amazon.com/auth/o2/token');
    expect(Object.fromEntries(new URLSearchParams(lwa.init.body))).toEqual({ grant_type: 'authorization_code', code: 'ANcode', redirect_uri: `${env.appUrl}/api/oauth/amazon/callback`, client_id: PLATFORM.amazonLwaClientId, client_secret: PLATFORM.amazonLwaClientSecret });
    const shown = (await admin().get(`/api/integrations/${conn._id}`).expect(200)).body.data;
    expect(shown.external.account).toBe('A3SELLER');
    expect(shown.credentials.refreshToken.set).toBe(true);
    expect(shown.configuration.ready).toBe(true);
    await queue.drain();
  });

  test('Flipkart (sandbox): partner app consent, refresh token kept with its expiry', async () => {
    const conn = await connection('flipkart', { mode: 'sandbox' });
    const { state, to, cookie } = await begin(conn);
    expect(to.origin + to.pathname).toBe('https://sandbox-api.flipkart.net/oauth-service/oauth/authorize');
    expect(Object.fromEntries(to.searchParams)).toEqual({ client_id: 'sf-fk-sandbox', redirect_uri: `${env.appUrl}/api/oauth/flipkart/callback`, response_type: 'code', scope: 'Seller_Api', state });
    clock.set('2026-11-12T06:00:00Z');
    const done = await request(app).get('/api/oauth/flipkart/callback').query({ code: 'fk-code', state }).set('Cookie', cookie).expect(302);
    expect(landing(done).searchParams.get('oauth')).toBe('connected');
    const token = calls.find((c) => c.url.startsWith('https://sandbox-api.flipkart.net/oauth-service/oauth/token'));
    expect(Object.fromEntries(new URL(token.url).searchParams)).toEqual({ redirect_uri: `${env.appUrl}/api/oauth/flipkart/callback`, grant_type: 'authorization_code', state, code: 'fk-code' });
    expect(token.init.headers.authorization).toBe(`Basic ${Buffer.from('sf-fk-sandbox:sf-fk-sandbox-secret').toString('base64')}`);
    const shown = (await admin().get(`/api/integrations/${conn._id}`).expect(200)).body.data;
    expect(shown.oauth.refreshExpiresAt).toBe('2027-05-11T06:00:00.000Z'); // 15552000 s = 180 days
    expect(shown.configuration.ready).toBe(true);
    await queue.drain();
  });

  test('the provider saying no, an expired state and a stale link all land on the screen with the reason', async () => {
    const conn = await connection('flipkart');
    const first = await begin(conn);
    const denied = await request(app).get('/api/oauth/flipkart/callback').query({ state: first.state, error: 'access_denied', error_description: 'Seller denied access' }).set('Cookie', first.cookie).expect(302);
    expect(landing(denied).searchParams.get('reason')).toBe('Flipkart said: Seller denied access');

    const second = await begin(conn);
    clock.set(new Date(Date.now() + 16 * 60 * 1000));
    const late = await request(app).get('/api/oauth/flipkart/callback').query({ state: second.state, code: 'x' }).set('Cookie', second.cookie).expect(302);
    expect(landing(late).searchParams.get('reason')).toMatch(/15 minutes/);
    clock.reset();

    const junk = await request(app).get('/api/oauth/flipkart/callback').query({ state: 'nonsense', code: 'x' }).expect(302);
    expect(landing(junk).pathname).toBe('/integrations');
    expect(landing(junk).searchParams.get('oauth')).toBe('failed');
    expect(calls).toHaveLength(0);
  });

  test('a consent link opened in another browser cannot attach that store here', async () => {
    // Someone presses Connect in their own company and sends the link on.
    const conn = await connection('flipkart', { mode: 'sandbox' });
    const mine = await begin(conn);
    const elsewhere = await request(app).get(mine.beginPath).expect(302);
    expect(landing(elsewhere).searchParams.get('oauth')).toBe('failed');
    expect(landing(elsewhere).searchParams.get('reason')).toMatch(/not started in this browser/);
    // ...or sends the provider's consent page itself: the reply comes back
    // without our cookie (or with another one) and is refused, unused.
    for (const cookie of [undefined, 'sf_oauth_state=someone-elses']) {
      const req = request(app).get('/api/oauth/flipkart/callback').query({ code: 'their-code', state: mine.state });
      const res = await (cookie ? req.set('Cookie', cookie) : req).expect(302);
      expect(landing(res).searchParams.get('reason')).toMatch(/not started in this browser/);
    }
    expect(calls).toHaveLength(0);
    const raw = await IntegrationConnection.findById(conn._id).lean();
    expect(raw.credentials?.refreshToken).toBeUndefined();
    // The admin's own browser can still finish.
    const done = await request(app).get('/api/oauth/flipkart/callback').query({ code: 'fk-code', state: mine.state }).set('Cookie', mine.cookie).expect(302);
    expect(landing(done).searchParams.get('oauth')).toBe('connected');
    await queue.drain();
  });

  test('approving a different seller account forgets the old account\'s items and links', async () => {
    const conn = await connection('amazon', { account: 'A1OLDSELLER' });
    const unit = w.u1._id;
    const product = (await admin().post('/api/products').send({ unit, name: 'Mixer', type: 'finished_good', codePrefix: 'F' }).expect(201)).body.data;
    await ExternalItem.create({ connection: conn._id, externalId: 'OLD-SKU', name: 'Mixer' });
    await ExternalItemLink.create({ connection: conn._id, product: product._id, unit, externalId: 'OLD-SKU' });
    const { state, cookie } = await begin(conn);
    const done = await request(app).get('/api/oauth/amazon/callback').query({ state, selling_partner_id: 'A3NEWSELLER', spapi_oauth_code: 'ANcode' }).set('Cookie', cookie).expect(302);
    expect(landing(done).searchParams.get('oauth')).toBe('connected');
    expect(await ExternalItem.countDocuments({ connection: conn._id })).toBe(0);
    expect(await ExternalItemLink.countDocuments({ connection: conn._id })).toBe(0);
    const shown = (await admin().get(`/api/integrations/${conn._id}`).expect(200)).body.data;
    expect(shown.external.account).toBe('A3NEWSELLER');
    await queue.drain();
  });

  test('only admins start it; it needs Sandbox/Live and StockFlow\'s app keys on the server', async () => {
    const live = await connection('shopify', { account: 'demo-shop.myshopify.com' });
    await api(w.managerU1.token).post(`/api/integrations/${live._id}/oauth/start`).expect(403);
    await api(w.viewer.token).post(`/api/integrations/${live._id}/oauth/start`).expect(403);

    const sim = (await admin().post('/api/integrations').send({ provider: 'shopify', name: 'sim', units: [w.u1._id] }).expect(201)).body.data;
    expect((await admin().post(`/api/integrations/${sim._id}/oauth/start`)).body.error.code).toBe('OAUTH_NEEDS_REAL_MODE');

    const noDomain = await connection('shopify');
    expect((await admin().post(`/api/integrations/${noDomain._id}/oauth/start`)).body.error.code).toBe('SHOP_DOMAIN_REQUIRED');

    const providers = (await admin().get('/api/integrations/providers').expect(200)).body.data;
    expect(providers.find((p) => p.id === 'flipkart').oauth).toEqual({ label: 'Connect with Flipkart', availableIn: ['sandbox', 'live'] });

    const keep = env.shopifyApiSecret;
    env.shopifyApiSecret = '';
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await admin().post(`/api/integrations/${live._id}/oauth/start`);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('OAUTH_APP_NOT_CONFIGURED');
      // Server setting names go to the operator's log, not to the customer.
      expect(res.body.error.message).not.toContain('SHOPIFY_API_SECRET');
      expect(warn.mock.calls.join(' ')).toContain('SHOPIFY_API_SECRET');
      expect((await admin().get('/api/integrations/providers')).body.data.find((p) => p.id === 'shopify').oauth.availableIn).toEqual([]);
    } finally {
      env.shopifyApiSecret = keep;
      warn.mockRestore();
    }
  });
});
