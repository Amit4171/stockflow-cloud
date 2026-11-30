// Stage 6: the shared integration engine and the Integration Control Centre.
//
// A fake API connector stands in for Shopify/Amazon/Flipkart here, so the
// engine's promises are tested on their own:
//   - credentials are write-only, encrypted, and never come back in clear
//   - nothing runs until the connection is fully configured for its mode
//   - stock pushes send the Channel-stock figure, only when it changed
//   - orders are applied once however often they arrive
//   - failures are recorded, retried (or not, for bad credentials)
//   - webhooks need a valid signature, are stored once, processed by the queue
//   - one company never sees another's connections or webhooks

const crypto = require('crypto');
const request = require('supertest');
const { useDatabase } = require('../helpers/db');
const { app, api, createUser, twoUnitWorld, product, stockUp } = require('../helpers/factory');
const models = require('../../backend/src/models');
const registry = require('../../backend/src/integrations');
const { IntegrationError } = require('../../backend/src/integrations/core/errors');
const scheduler = require('../../backend/src/integrations/core/scheduler');
const engine = require('../../backend/src/integrations/core/syncEngine');
const jobs = require('../../backend/src/jobs');
const queue = require('../../backend/src/queues');
const events = require('../../backend/src/events');
const { withTenant } = require('../../backend/src/security/tenantContext');
const clock = require('../../backend/src/utils/clock');

const { IntegrationConnection, ExternalItemLink, IntegrationLog, WebhookInbox, ChannelOrder, ChannelAllocation, StockMovement, AuditLog, Job, Tenant, BusinessUnit } = models;

useDatabase();

// ---------------------------------------------------------------- fake connector
const shop = {};
function resetShop() {
  Object.assign(shop, {
    listings: [],
    orders: [],
    pushed: [],
    refuse: new Set(),
    fail: null, // an Error to throw from the next call
    calls: [],
  });
}

const fakeDef = {
  label: 'Test Shop',
  category: 'storefront',
  kind: 'api',
  modes: ['simulated', 'sandbox', 'live'],
  capabilities: ['items', 'stock_push', 'orders', 'webhooks'],
  schedule: { items: 360, stock_push: 15, orders: 5 },
  accountLabel: 'Shop domain',
  credentialFields: [
    { key: 'accessToken', label: 'API token', requiredIn: ['sandbox', 'live'] },
    { key: 'webhookSecret', label: 'Webhook secret', requiredIn: ['sandbox', 'live'] },
  ],
  settingsFields: [{ key: 'locationName', label: 'Location', type: 'text' }],
  defaultSettings: { stockPushEnabled: true, orderImportEnabled: true },
  allocationChannel: 'shopify',
  orderChannel: 'shopify',
  itemMatch: { field: 'sku', by: ['sku', 'code'] },
  createClient(ctx) {
    const secret = ctx.credentials.webhookSecret || 'simulated-secret';
    const guard = (name) => {
      shop.calls.push(name);
      if (shop.fail) {
        const err = shop.fail;
        shop.fail = null;
        throw err;
      }
    };
    return {
      async testConnection() { guard('test'); return { account: ctx.account || 'demo.myshop.test' }; },
      async fetchItems() { guard('items'); return shop.listings; },
      async pushStock(updates) {
        guard('push');
        return updates.map((u) => {
          if (shop.refuse.has(u.externalId)) return { externalId: u.externalId, ok: false, error: 'Listing is archived' };
          shop.pushed.push(u);
          return { externalId: u.externalId, ok: true };
        });
      },
      async fetchOrders({ since }) {
        guard('orders');
        const list = shop.orders.filter((o) => new Date(o.updatedAt) > since);
        const cursor = list.reduce((m, o) => (new Date(o.updatedAt) > m ? new Date(o.updatedAt) : m), since);
        return { orders: list, cursor };
      },
      verifyWebhook({ headers, rawBody }) {
        const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('base64');
        const got = String(headers['x-test-signature'] || '');
        return got.length === expected.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
      },
      parseWebhook({ headers, body }) {
        if (headers['x-test-topic'] === 'shop/update') return { eventId: headers['x-test-id'], topic: 'shop/update', ignore: true };
        return { eventId: headers['x-test-id'], topic: headers['x-test-topic'], orders: [body] };
      },
    };
  },
};

const sign = (body, secret = 'simulated-secret') => crypto.createHmac('sha256', secret).update(body).digest('base64');

describe('Integration engine and Control Centre (Stage 6)', () => {
  let w;
  let faucet;
  let valve;
  let restore;
  const admin = () => api(w.admin.token);

  beforeAll(() => {
    jobs.registerAll();
    restore = registry.replaceForTest('shopify', fakeDef);
  });
  afterAll(() => restore());

  beforeEach(async () => {
    resetShop();
    scheduler._recent.clear();
    w = await twoUnitWorld();
    faucet = await product(w.u1, { name: 'Premium Faucet', codePrefix: 'F', catalogKey: 'PREMIUM-FAUCET' }, w.admin);
    valve = await product(w.u1, { name: 'Angle Valve', codePrefix: 'A', catalogKey: 'ANGLE-VALVE' }, w.admin);
  });
  afterEach(() => clock.reset());

  async function connect(body = {}) {
    const res = await admin().post('/api/integrations').send({ provider: 'shopify', name: 'Web shop', units: [w.u1._id], ...body });
    expect(res.status).toBe(201);
    return res.body.data;
  }
  async function connected(body) {
    const conn = await connect(body);
    await queue.drain(); // the set-up test
    return conn;
  }
  const run = (id, task, extra = {}) => admin().post(`/api/integrations/${id}/run`).send({ task, ...extra });

  // ------------------------------------------------------------ set-up
  test('provider list and Control Centre include Tally and API connections', async () => {
    const providers = await admin().get('/api/integrations/providers').expect(200);
    const ids = providers.body.data.map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining(['tally', 'shopify']));
    expect(JSON.stringify(providers.body.data)).not.toContain('createClient');

    await admin().post('/api/integrations/tally').send({ name: 'Books', units: [w.u2._id] }).expect(201);
    await connect();
    const overview = await admin().get('/api/integrations').expect(200);
    expect(overview.body.data.connections.map((c) => c.provider).sort()).toEqual(['shopify', 'tally']);
    expect(overview.body.data.totals).toMatchObject({ connections: 2, pendingExternalConfiguration: 2 });

    // Tally is set up from its own screen.
    const tally = await admin().post('/api/integrations').send({ provider: 'tally', name: 'x', units: [w.u1._id] });
    expect(tally.status).toBe(400);
    expect(tally.body.error.code).toBe('USE_PROVIDER_SCREEN');
  });

  test('permissions: manager reads and syncs, only admin configures, viewer sees nothing', async () => {
    const conn = await connected();
    await api(w.managerU1.token).get('/api/integrations').expect(200);
    await api(w.managerU1.token).post(`/api/integrations/${conn._id}/run`).send({ task: 'test' }).expect(200);
    await api(w.managerU1.token).put(`/api/integrations/${conn._id}/credentials`).send({ values: { accessToken: 'x' } }).expect(403);
    await api(w.managerU1.token).post('/api/integrations').send({ provider: 'shopify', name: 'x', units: [w.u1._id] }).expect(403);
    await api(w.viewer.token).get('/api/integrations').expect(403);
    await api(w.operatorU2.token).get(`/api/integrations/${conn._id}`).expect(403);
  });

  test('simulated connection is tested in the background and becomes connected', async () => {
    const conn = await connect();
    expect(conn).toMatchObject({ status: 'pending_configuration', mode: 'simulated', pendingExternalConfiguration: true, testQueued: true });
    expect(conn.configuration).toEqual({ ready: true, missing: [] });
    expect(conn.webhookUrl).toMatch(/\/api\/webhooks\/shopify\/[A-Za-z0-9_-]{32}$/);
    const out = await queue.drain();
    expect(out).toEqual([expect.objectContaining({ type: 'integration.sync', ok: true })]);
    const after = await admin().get(`/api/integrations/${conn._id}`).expect(200);
    expect(after.body.data).toMatchObject({ status: 'connected', state: 'connected' });
    expect(after.body.data.sync.test).toMatchObject({ running: false, lastCount: 0 });
    const history = await admin().get(`/api/integrations/${conn._id}/history`).expect(200);
    expect(history.body.data.map((l) => l.action)).toEqual(['test', 'created']);
  });

  test('sandbox needs credentials; they are stored encrypted and only ever shown masked', async () => {
    const conn = await connect({ mode: 'sandbox' });
    expect(conn.configuration.missing).toEqual(['Shop domain', 'API token', 'Webhook secret']);
    expect(conn.testQueued).toBe(false);
    const early = await run(conn._id, 'test');
    expect(early.status).toBe(409);
    expect(early.body.error).toMatchObject({ code: 'PENDING_CONFIGURATION', details: { missing: ['Shop domain', 'API token', 'Webhook secret'] } });

    const unknown = await admin().put(`/api/integrations/${conn._id}/credentials`).send({ values: { password: 'x' } });
    expect(unknown.status).toBe(400);

    await admin().patch(`/api/integrations/${conn._id}`).send({ account: 'sandbox-shop.myshopify.com' }).expect(200);
    const saved = await admin().put(`/api/integrations/${conn._id}/credentials`).send({ values: { accessToken: 'shpat_supersecret_1234', webhookSecret: 'whsec_abcdef' } }).expect(200);
    expect(saved.body.data.credentials.accessToken).toEqual({ set: true, preview: expect.stringMatching(/1234$/) });
    expect(JSON.stringify(saved.body.data)).not.toContain('supersecret');
    expect(saved.body.data.testQueued).toBe(true);

    const raw = await IntegrationConnection.findById(conn._id).lean();
    expect(raw.credentials.accessToken).not.toContain('supersecret');
    const audits = await AuditLog.find({ action: 'integration.credentials' }).lean();
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits)).not.toContain('supersecret');

    // Removing a required credential puts the connection back to "needs set-up".
    const removed = await admin().put(`/api/integrations/${conn._id}/credentials`).send({ values: { webhookSecret: '' } }).expect(200);
    expect(removed.body.data.credentials.webhookSecret).toBeUndefined();
    expect(removed.body.data.configuration.missing).toEqual(['Webhook secret']);
  });

  test('settings are checked against the connector\'s own fields', async () => {
    const conn = await connect();
    const bad = await admin().patch(`/api/integrations/${conn._id}`).send({ settings: { colour: 'red' } });
    expect(bad.status).toBe(400);
    const fast = await admin().patch(`/api/integrations/${conn._id}`).send({ settings: { schedule: { orders: 1 } } });
    expect(fast.status).toBe(400);
    const otherUnit = await admin().patch(`/api/integrations/${conn._id}`).send({ settings: { orderUnit: String(w.u2._id) } });
    expect(otherUnit.body.error.code).toBe('UNIT_MISMATCH');
    const good = await admin().patch(`/api/integrations/${conn._id}`).send({ settings: { locationName: 'Main', schedule: { orders: 10 } } }).expect(200);
    expect(good.body.data.settings).toMatchObject({ locationName: 'Main', schedule: { orders: 10 }, stockPushEnabled: true });
  });

  // ------------------------------------------------------------ items + stock
  test('items sync matches by SKU, and stock push sends only changed figures', async () => {
    const conn = await connected();
    shop.listings = [
      { externalId: 'gid://v/1', name: 'Faucet listing', sku: 'premium-faucet' },
      { externalId: 'gid://v/2', name: 'Valve listing', sku: 'ANGLE-VALVE' },
      { externalId: 'gid://v/3', name: 'Mystery', sku: 'NOT-OURS' },
    ];
    await stockUp(w.u1, faucet, 10);
    const items = await run(conn._id, 'items').expect(200);
    expect(items.body.data).toMatchObject({ count: 3, details: { matched: 2 } });
    // Newly matched items get a stock push queued straight away.
    expect(await Job.countDocuments({ type: 'integration.sync', 'payload.task': 'stock_push' })).toBe(1);

    const first = await run(conn._id, 'stock_push').expect(200);
    expect(first.body.data.details).toMatchObject({ sent: 2, unchanged: 0 });
    expect(shop.pushed).toEqual(expect.arrayContaining([
      // meta: what the items sync saved for the listing (none for this fake).
      { externalId: 'gid://v/1', sku: 'PREMIUM-FAUCET', quantity: 10, meta: {} },
      { externalId: 'gid://v/2', sku: 'ANGLE-VALVE', quantity: 0, meta: {} },
    ]));

    shop.pushed = [];
    const again = await run(conn._id, 'stock_push').expect(200);
    expect(again.body.data.details).toMatchObject({ sent: 0, unchanged: 2 });
    expect(shop.pushed).toEqual([]);

    // A channel share of 50% and one more piece on the shelf.
    await ChannelAllocation.create({ sku: 'PREMIUM-FAUCET', channel: 'shopify', mode: 'percent', value: 50 });
    await stockUp(w.u1, faucet, 1);
    await run(conn._id, 'stock_push').expect(200);
    expect(shop.pushed).toEqual([{ externalId: 'gid://v/1', sku: 'PREMIUM-FAUCET', quantity: 5, meta: {} }]);

    // force resends everything
    shop.pushed = [];
    await run(conn._id, 'stock_push', { force: true }).expect(200);
    expect(shop.pushed).toHaveLength(2);

    const map = await admin().get(`/api/integrations/${conn._id}/items`).expect(200);
    const row = map.body.data.find((r) => r.product.code === faucet.code);
    expect(row.link).toMatchObject({ externalId: 'gid://v/1', matchedBy: 'sku', lastPushedQty: 5 });
    expect(map.body.counts).toMatchObject({ mapped: 2, unmapped: 0, externalItems: 3 });
  });

  test('a refused listing is marked and tried again on the next push', async () => {
    const conn = await connected();
    shop.listings = [{ externalId: 'L1', name: 'Faucet', sku: 'PREMIUM-FAUCET' }];
    await run(conn._id, 'items').expect(200);
    shop.refuse.add('L1');
    const res = await run(conn._id, 'stock_push').expect(200);
    expect(res.body.data).toMatchObject({ warning: true, details: { sent: 0, refused: [{ externalId: 'L1', error: 'Listing is archived' }] } });
    expect((await ExternalItemLink.findOne({ externalId: 'L1' }).lean()).pushError).toBe('Listing is archived');
    expect((await IntegrationLog.findOne({ action: 'stock_push' }).lean()).status).toBe('warning');
    shop.refuse.clear();
    const retry = await run(conn._id, 'stock_push').expect(200);
    expect(retry.body.data.details.sent).toBe(1);
    expect((await ExternalItemLink.findOne({ externalId: 'L1' }).lean()).pushError).toBeUndefined();
  });

  test('manual mapping: unknown and taken listings are refused, a new link is pushed in full', async () => {
    const conn = await connected();
    shop.listings = [{ externalId: 'L1', name: 'Faucet', sku: 'X-1' }, { externalId: 'L2', name: 'Valve', sku: 'X-2' }];
    await run(conn._id, 'items').expect(200);
    const unknown = await admin().put(`/api/integrations/${conn._id}/items`).send({ product: faucet._id, externalId: 'nope' });
    expect(unknown.body.error.code).toBe('UNKNOWN_EXTERNAL_ITEM');
    await admin().put(`/api/integrations/${conn._id}/items`).send({ product: faucet._id, externalId: 'L1' }).expect(200);
    const taken = await admin().put(`/api/integrations/${conn._id}/items`).send({ product: valve._id, externalId: 'L1' });
    expect(taken.body.error.code).toBe('EXTERNAL_ITEM_TAKEN');
    const search = await admin().get(`/api/integrations/${conn._id}/external-items?search=valve`).expect(200);
    expect(search.body.data.map((e) => e.externalId)).toEqual(['L2']);
    expect(await Job.countDocuments({ 'payload.task': 'stock_push', 'payload.trigger': 'mapping' })).toBe(1);
    await admin().put(`/api/integrations/${conn._id}/items`).send({ product: faucet._id, externalId: null }).expect(200);
    expect(await ExternalItemLink.countDocuments()).toBe(0);
  });

  // ------------------------------------------------------------ orders
  test('orders: reserved once, dispatched once, however often they are fetched', async () => {
    const conn = await connected();
    await stockUp(w.u1, faucet, 10);
    const t0 = clock.now();
    const order = (status, minutes, extra = {}) => ({
      externalOrderId: '5001', status, customerName: 'Asha', placedAt: t0,
      updatedAt: new Date(t0.getTime() + minutes * 60000),
      lines: [{ externalId: 'L1', sku: 'PREMIUM-FAUCET', quantity: 2, unitPrice: 999 }], ...extra,
    });
    shop.orders = [order('open', 1)];
    const first = await run(conn._id, 'orders').expect(200);
    expect(first.body.data.details.counts).toEqual({ created: 1 });
    let saved = await ChannelOrder.findOne({ externalOrderId: '5001' }).lean();
    expect(saved).toMatchObject({ channel: 'shopify', status: 'reserved' });

    // Fetched again (cursor reset to simulate a provider replay): nothing changes.
    await IntegrationConnection.updateOne({ _id: conn._id }, { $unset: { cursors: 1 } });
    const replay = await run(conn._id, 'orders').expect(200);
    expect(replay.body.data.details.counts).toEqual({ unchanged: 1 });

    shop.orders = [order('shipped', 2)];
    await run(conn._id, 'orders').expect(200);
    await IntegrationConnection.updateOne({ _id: conn._id }, { $unset: { cursors: 1 } });
    await run(conn._id, 'orders').expect(200);
    saved = await ChannelOrder.findOne({ externalOrderId: '5001' }).lean();
    expect(saved.status).toBe('dispatched');
    expect(await StockMovement.countDocuments({ type: 'CHANNEL_DISPATCH' })).toBe(1);

    // Cancelled after it left: no stock change, flagged for a person.
    shop.orders = [order('cancelled', 3)];
    const late = await run(conn._id, 'orders').expect(200);
    expect(late.body.data).toMatchObject({ warning: true, details: { counts: { needs_attention: 1 } } });

    // Returned: goods come back in.
    shop.orders = [order('returned', 4)];
    await run(conn._id, 'orders').expect(200);
    saved = await ChannelOrder.findOne({ externalOrderId: '5001' }).lean();
    expect(saved.status).toBe('returned');
    expect(await StockMovement.countDocuments({ type: 'CHANNEL_RETURN' })).toBe(1);
  });

  test('orders: an order cancelled before we saw it is ignored; cancelling an open one releases stock', async () => {
    const conn = await connected();
    await stockUp(w.u1, faucet, 5);
    const now = clock.now();
    shop.orders = [
      { externalOrderId: 'C1', status: 'cancelled', lines: [{ sku: 'PREMIUM-FAUCET', quantity: 1 }], updatedAt: new Date(now.getTime() + 1000) },
      { externalOrderId: 'C2', status: 'open', lines: [{ sku: 'PREMIUM-FAUCET', quantity: 3 }], updatedAt: new Date(now.getTime() + 2000) },
    ];
    await run(conn._id, 'orders').expect(200);
    expect(await ChannelOrder.countDocuments({ externalOrderId: 'C1' })).toBe(0);
    shop.orders = [{ ...shop.orders[1], status: 'cancelled', updatedAt: new Date(now.getTime() + 3000) }];
    await run(conn._id, 'orders').expect(200);
    expect((await ChannelOrder.findOne({ externalOrderId: 'C2' }).lean()).status).toBe('cancelled');
    const row = await models.Inventory.findOne({ product: faucet._id }).lean();
    expect(row.reserved).toBe(0);
  });

  test('orders: an unknown SKU is reported and fetched again until it can be taken in', async () => {
    const conn = await connected();
    const now = clock.now();
    shop.orders = [{ externalOrderId: 'U1', status: 'open', lines: [{ sku: 'NOT-OURS', quantity: 1 }], updatedAt: new Date(now.getTime() + 1000) }];
    const res = await run(conn._id, 'orders').expect(200);
    expect(res.body.data).toMatchObject({ warning: true, details: { counts: { failed: 1 }, problems: [{ externalOrderId: 'U1', code: 'UNKNOWN_SKU' }] } });
    const cursor = (await IntegrationConnection.findById(conn._id).lean()).cursors.ordersUpdatedAfter;
    expect(new Date(cursor).getTime()).toBeLessThan(now.getTime() + 1000);
    // Someone gives the item that SKU; the next run takes the order in.
    await models.Product.updateOne({ _id: valve._id }, { $set: { catalogKey: 'NOT-OURS' } });
    await stockUp(w.u1, valve, 2);
    const next = await run(conn._id, 'orders').expect(200);
    expect(next.body.data.details.counts).toEqual({ created: 1 });
  });

  // ------------------------------------------------------------ failures
  test('bad credentials mark the connection "error" and the job is not retried', async () => {
    const conn = await connected();
    shop.fail = new IntegrationError('Test Shop refused the credentials (401): Invalid API key', { code: 'PROVIDER_AUTH', auth: true });
    await scheduler.enqueueTask({ _id: conn._id, tenant: (await IntegrationConnection.findById(conn._id)).tenant }, 'items');
    const out = await queue.drain();
    expect(out[0]).toMatchObject({ ok: false, dead: true });
    const after = await admin().get(`/api/integrations/${conn._id}`).expect(200);
    expect(after.body.data).toMatchObject({ status: 'error', state: 'error', health: { consecutiveFailures: 1 } });
    expect(after.body.data.sync.items.lastError).toMatch(/Invalid API key/);
    expect(after.body.data.sync.items.running).toBe(false);
    // New credentials clear the error and queue a fresh test.
    const saved = await admin().put(`/api/integrations/${conn._id}/credentials`).send({ values: { accessToken: 'new' } }).expect(200);
    expect(saved.body.data.status).toBe('pending_configuration');
    await queue.drain();
    expect((await IntegrationConnection.findById(conn._id).lean()).status).toBe('connected');
  });

  test('a provider outage is retried later, honouring Retry-After', async () => {
    const conn = await connected();
    shop.fail = new IntegrationError('Test Shop asked us to slow down (429)', { code: 'PROVIDER_RATE_LIMIT', retryable: true, retryAfterMs: 5 * 60 * 1000 });
    const c = await IntegrationConnection.findById(conn._id);
    await scheduler.enqueueTask(c, 'orders');
    const out = await queue.drain();
    expect(out[0]).toMatchObject({ ok: false, dead: false });
    const job = await Job.findOne({ type: 'integration.sync', 'payload.task': 'orders' }).lean();
    expect(job.state).toBe('failed');
    expect(job.runAt.getTime() - Date.now()).toBeGreaterThan(4 * 60 * 1000);
    const after = await admin().get(`/api/integrations/${conn._id}`).expect(200);
    expect(after.body.data).toMatchObject({ status: 'connected', state: 'warning' });
    // The person pressing the button sees the provider's message as a 502.
    shop.fail = new IntegrationError('Test Shop had a problem (503)', { code: 'PROVIDER_ERROR', retryable: true });
    const manual = await run(conn._id, 'orders');
    expect(manual.status).toBe(502);
    expect(manual.body.error.code).toBe('PROVIDER_ERROR');
  });

  test('two runs of the same task never overlap', async () => {
    const conn = await connected();
    const tenant = (await IntegrationConnection.findById(conn._id)).tenant;
    await IntegrationConnection.updateOne({ _id: conn._id }, { $set: { 'sync.items.lockedUntil': new Date(clock.now().getTime() + 60000) } });
    const res = await withTenant(tenant, () => engine.runTask(conn._id, 'items'));
    expect(res).toMatchObject({ skipped: true });
    expect(shop.calls).not.toContain('items');
    // An old lock (server died mid-run) does not block forever.
    await IntegrationConnection.updateOne({ _id: conn._id }, { $set: { 'sync.items.lockedUntil': new Date(clock.now().getTime() - 1000) } });
    const later = await withTenant(tenant, () => engine.runTask(conn._id, 'items'));
    expect(later.skipped).toBeUndefined();
  });

  test('pausing keeps the webhook address; removing retires it and a revived connection gets a new one', async () => {
    const conn = await connected();
    const path = new URL(conn.webhookUrl).pathname;
    const ping = () => request(app).post(path).set('content-type', 'application/json').send('{}');
    await admin().patch(`/api/integrations/${conn._id}`).send({ enabled: false }).expect(200);
    // While paused, deliveries are acknowledged (so the provider stops
    // retrying) but nothing is stored or acted on.
    const paused = await ping().expect(200);
    expect(JSON.stringify(paused.body)).toContain('switched off');
    expect(await WebhookInbox.countDocuments({ connection: conn._id })).toBe(0);
    const back = await admin().patch(`/api/integrations/${conn._id}`).send({ enabled: true }).expect(200);
    expect(back.body.data.webhookUrl).toBe(conn.webhookUrl);

    await admin().delete(`/api/integrations/${conn._id}`).expect(200);
    expect((await ping()).status).toBe(404);
    const revived = await admin().patch(`/api/integrations/${conn._id}`).send({ enabled: true }).expect(200);
    expect(revived.body.data.webhookUrl).toEqual(expect.any(String));
    expect(revived.body.data.webhookUrl).not.toBe(conn.webhookUrl);
  });

  test('switched-off connections and switched-off stock updates do not run', async () => {
    const conn = await connected();
    await admin().patch(`/api/integrations/${conn._id}`).send({ settings: { stockPushEnabled: false } }).expect(200);
    expect((await run(conn._id, 'stock_push')).body.error.code).toBe('STOCK_PUSH_OFF');
    await admin().patch(`/api/integrations/${conn._id}`).send({ enabled: false }).expect(200);
    expect((await run(conn._id, 'items')).body.error.code).toBe('CONNECTION_DISABLED');
  });

  test('switching to live clears test data and starts with sending switched off', async () => {
    const conn = await connected();
    shop.listings = [{ externalId: 'L1', name: 'Faucet', sku: 'PREMIUM-FAUCET' }];
    await run(conn._id, 'items').expect(200);
    const live = await admin().patch(`/api/integrations/${conn._id}`).send({ mode: 'live', account: 'real-shop.myshopify.com' }).expect(200);
    expect(live.body.data).toMatchObject({ mode: 'live', status: 'pending_configuration', pendingExternalConfiguration: true });
    expect(live.body.data.settings).toMatchObject({ stockPushEnabled: false, orderImportEnabled: false });
    expect(live.body.data.configuration.missing).toEqual(['API token', 'Webhook secret']);
    expect(await ExternalItemLink.countDocuments()).toBe(0);
    expect(await models.ExternalItem.countDocuments()).toBe(0);
  });

  // ------------------------------------------------------------ webhooks
  test('webhooks: signature checked, stored once, processed by the queue', async () => {
    const conn = await connected();
    await stockUp(w.u1, faucet, 4);
    const path = new URL(conn.webhookUrl).pathname;
    const body = JSON.stringify({ externalOrderId: 'W1', status: 'open', lines: [{ sku: 'PREMIUM-FAUCET', quantity: 1 }] });
    const send = (sig, id = 'evt-1', topic = 'orders/create') => request(app).post(path).set('content-type', 'application/json')
      .set('x-test-signature', sig).set('x-test-id', id).set('x-test-topic', topic).send(body);

    const forged = await send(sign(body, 'wrong'));
    expect(forged.status).toBe(401);
    expect(await WebhookInbox.countDocuments()).toBe(0);

    const ok = await send(sign(body));
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ received: true });
    const dup = await send(sign(body));
    expect(dup.body).toEqual({ duplicate: true });
    expect(await WebhookInbox.countDocuments()).toBe(1);

    await queue.drain();
    const inbox = await WebhookInbox.findOne().lean();
    expect(inbox).toMatchObject({ status: 'processed', attempts: 1, result: { orders: [{ externalOrderId: 'W1', outcome: 'created' }] } });
    expect((await ChannelOrder.findOne({ externalOrderId: 'W1' }).lean()).status).toBe('reserved');

    const ignored = await send(sign(body), 'evt-2', 'shop/update');
    expect(ignored.body).toMatchObject({ ignored: true });

    const list = await admin().get(`/api/integrations/${conn._id}/webhooks`).expect(200);
    expect(list.body.data.map((e) => e.status)).toEqual(['ignored', 'processed']);
    expect(list.body.data[0].payload?.raw).toBeUndefined();

    expect((await request(app).post('/api/webhooks/shopify/not-a-real-key-123456').send(body)).status).toBe(404);
    expect((await request(app).post('/api/webhooks/nosuch/abcdefghijklmnopqrstuvwxyz').send(body)).status).toBe(404);
  });

  test('webhooks: a failed event can be retried from the screen', async () => {
    const conn = await connected();
    const path = new URL(conn.webhookUrl).pathname;
    // Unknown SKU -> fails in the job, then succeeds after the item gets the SKU.
    const body = JSON.stringify({ externalOrderId: 'W9', status: 'open', lines: [{ sku: 'LATER-SKU', quantity: 1 }] });
    await request(app).post(path).set('x-test-signature', sign(body)).set('x-test-id', 'e9').set('content-type', 'application/json').send(body).expect(200);
    await queue.drain();
    const failed = await WebhookInbox.findOne().lean();
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatch(/LATER-SKU/);
    await models.Product.updateOne({ _id: valve._id }, { $set: { catalogKey: 'LATER-SKU' } });
    await stockUp(w.u1, valve, 1);
    await Job.deleteMany({});
    await admin().post(`/api/integrations/${conn._id}/webhooks/${failed._id}/retry`).expect(200);
    await queue.drain();
    expect((await WebhookInbox.findById(failed._id).lean()).status).toBe('processed');
    await admin().post(`/api/integrations/${conn._id}/webhooks/${failed._id}/retry`).expect(404);
  });

  // ------------------------------------------------------------ scheduling
  test('scheduler queues due tasks once and skips what is not due', async () => {
    const conn = await connected();
    await Job.deleteMany({});
    expect(await scheduler.scheduleDue()).toBe(3); // items, stock_push, orders
    expect(await scheduler.scheduleDue()).toBe(0); // already waiting
    await queue.drain();
    expect(await scheduler.scheduleDue()).toBe(0); // just ran
    clock.set(new Date(Date.now() + 6 * 60 * 1000));
    expect(await scheduler.scheduleDue()).toBe(1); // orders every 5 min
    await admin().patch(`/api/integrations/${conn._id}`).send({ settings: { schedule: { orders: 0 } } }).expect(200);
    await Job.deleteMany({});
    expect(await scheduler.scheduleDue()).toBe(0);
  });

  test('a stock change queues a delayed push for connections selling from that unit', async () => {
    const conn = await connected();
    await Job.deleteMany({});
    const seen = [];
    const listener = (e) => seen.push(e);
    events.subscribe('stock.changed', listener);
    await stockUp(w.u1, faucet, 3);
    await new Promise((r) => setTimeout(r, 100));
    events.unsubscribe('stock.changed', listener);
    expect(seen).toEqual(expect.arrayContaining([expect.objectContaining({ unit: String(w.u1._id), product: String(faucet._id) })]));

    scheduler._recent.clear();
    const tenant = String((await IntegrationConnection.findById(conn._id)).tenant);
    await scheduler.onStockChanged({ tenant, unit: String(w.u1._id) });
    await scheduler.onStockChanged({ tenant, unit: String(w.u1._id) }); // debounced
    const pushJobs = await Job.find({ 'payload.task': 'stock_push' }).lean();
    expect(pushJobs).toHaveLength(1);
    expect(pushJobs[0].runAt.getTime()).toBeGreaterThan(Date.now() + 10000);
    // A unit the connection doesn't sell from: nothing.
    scheduler._recent.clear();
    await Job.deleteMany({});
    await scheduler.onStockChanged({ tenant, unit: String(w.u2._id) });
    expect(await Job.countDocuments()).toBe(0);
  });

  test('connection jobs and removal: credentials and links go, history stays', async () => {
    const conn = await connected();
    const jobsRes = await admin().get(`/api/integrations/${conn._id}/jobs`).expect(200);
    expect(jobsRes.body.data).toEqual([expect.objectContaining({ task: 'test', trigger: 'setup', state: 'succeeded' })]);
    await admin().put(`/api/integrations/${conn._id}/credentials`).send({ values: { accessToken: 'abc' } }).expect(200);
    const rotated = await admin().post(`/api/integrations/${conn._id}/webhook-key`).expect(200);
    expect(rotated.body.data.webhookUrl).not.toBe(conn.webhookUrl);
    await admin().delete(`/api/integrations/${conn._id}`).expect(200);
    const raw = await IntegrationConnection.findById(conn._id).lean();
    expect(raw).toMatchObject({ enabled: false, status: 'disabled' });
    expect(raw.credentials || {}).toEqual({}); // empty objects are not stored
    expect(raw.webhookKey).toBeUndefined();
    expect(await IntegrationLog.countDocuments({ connection: conn._id })).toBeGreaterThan(2);
  });

  test('another company cannot see the connection or reach it through its webhook', async () => {
    const conn = await connected();
    const other = await Tenant.create({ name: 'Other Co', state: 'KA', subscription: { status: 'active', plan: 'business', currentPeriodStart: new Date('2024-01-01'), currentPeriodEnd: new Date('2099-01-01') } });
    const outsider = await withTenant(other._id, () => createUser({ role: 'admin' }));
    const theirUnit = await withTenant(other._id, () => BusinessUnit.create({ code: 'X1', name: 'Theirs', type: 'trading' }));
    await api(outsider.token).get(`/api/integrations/${conn._id}`).expect(404);
    await api(outsider.token).post(`/api/integrations/${conn._id}/run`).send({ task: 'test' }).expect(404);
    const theirs = await api(outsider.token).get('/api/integrations').expect(200);
    expect(theirs.body.data.connections).toEqual([]);
    // Using our unit id from their company is refused.
    const sneaky = await api(outsider.token).post('/api/integrations').send({ provider: 'shopify', name: 'x', units: [w.u1._id] });
    expect(sneaky.status).toBe(404);
    // Their own connection, with its own webhook, lands in their company only.
    const mine = await api(outsider.token).post('/api/integrations').send({ provider: 'shopify', name: 'Theirs', units: [theirUnit._id] }).expect(201);
    const body = JSON.stringify({ externalOrderId: 'T1', status: 'cancelled', lines: [] });
    await request(app).post(new URL(mine.body.data.webhookUrl).pathname).set('x-test-signature', sign(body)).set('x-test-id', 'same-id').set('content-type', 'application/json').send(body).expect(200);
    await request(app).post(new URL(conn.webhookUrl).pathname).set('x-test-signature', sign(body)).set('x-test-id', 'same-id').set('content-type', 'application/json').send(body).expect(200);
    const rows = await withTenant(other._id, () => WebhookInbox.find().lean());
    expect(rows).toHaveLength(1);
    expect(String(rows[0].connection)).toBe(mine.body.data._id);
  });
});
