// Stage 6: Simulated mode. A connector that uses the shared pretend shop
// (integrations/core/simulator.js) must work end to end with no account:
// item list -> automatic matching -> stock push -> orders by fetch and by
// signed webhook -> shipment, cancellation and return applied to stock.

const request = require('supertest');
const { useDatabase } = require('../helpers/db');
const { app, api, createUser, twoUnitWorld, product, stockUp } = require('../helpers/factory');
const models = require('../../backend/src/models');
const registry = require('../../backend/src/integrations');
const simulator = require('../../backend/src/integrations/core/simulator');
const jobs = require('../../backend/src/jobs');
const queue = require('../../backend/src/queues');
const { withTenant } = require('../../backend/src/security/tenantContext');

const { ChannelOrder, ExternalItemLink, SimulatedChannel, Tenant, Inventory } = models;

useDatabase();

// Only what a real connector would add on top of the simulator: its live
// client is not reached in these tests.
const simDef = {
  label: 'Sim Market',
  category: 'marketplace',
  kind: 'api',
  modes: ['simulated', 'sandbox', 'live'],
  capabilities: ['items', 'stock_push', 'orders', 'webhooks'],
  schedule: { items: 360, stock_push: 15, orders: 10 },
  accountLabel: 'Seller ID',
  credentialFields: [{ key: 'apiKey', label: 'API key', requiredIn: ['sandbox', 'live'] }],
  defaultSettings: { stockPushEnabled: true, orderImportEnabled: true },
  allocationChannel: 'amazon',
  orderChannel: 'amazon',
  itemMatch: { field: 'sku', by: ['sku', 'code'] },
  simulator: true,
  createClient(ctx) {
    if (ctx.mode === 'simulated') return simulator.createClient(ctx, this);
    throw new Error('the live client is not used in this test');
  },
};

describe('Simulated mode (Stage 6)', () => {
  let w;
  let faucet;
  let valve;
  let restore;
  const admin = () => api(w.admin.token);
  const run = (id, task, extra = {}) => admin().post(`/api/integrations/${id}/run`).send({ task, ...extra });
  const simulate = (id, event) => admin().post(`/api/integrations/${id}/simulate`).send({ event });
  const order = (externalOrderId) => ChannelOrder.findOne({ channel: 'amazon', externalOrderId }).lean();
  const balance = async (p) => (await Inventory.find({ product: p._id }).lean()).reduce((s, r) => ({ quantity: s.quantity + r.quantity, reserved: s.reserved + r.reserved }), { quantity: 0, reserved: 0 });

  beforeAll(() => {
    jobs.registerAll();
    restore = registry.replaceForTest('amazon', { ...simDef, createClient: simDef.createClient.bind(simDef) });
  });
  afterAll(() => restore());

  beforeEach(async () => {
    w = await twoUnitWorld();
    faucet = await product(w.u1, { name: 'Premium Faucet', codePrefix: 'F', catalogKey: 'PREMIUM-FAUCET' }, w.admin);
    valve = await product(w.u1, { name: 'Angle Valve', codePrefix: 'A', catalogKey: 'ANGLE-VALVE' }, w.admin);
    await stockUp(w.u1, faucet, 10, 1000);
    await stockUp(w.u1, valve, 4, 200);
  });

  async function connected() {
    const res = await admin().post('/api/integrations').send({ provider: 'amazon', name: 'Seller account', units: [w.u1._id] }).expect(201);
    await queue.drain();
    return res.body.data;
  }

  test('the pretend shop is built from the company\'s own items and matched automatically', async () => {
    const conn = await connected();
    const got = await admin().get(`/api/integrations/${conn._id}`).expect(200);
    expect(got.body.data).toMatchObject({ state: 'connected', mode: 'simulated', pendingExternalConfiguration: true });
    expect(got.body.data.sync.test.lastMessage).toBe('Simulated Sim Market answered: 3 listings, 1 orders');

    const items = await run(conn._id, 'items').expect(200);
    expect(items.body.data.message).toBe('3 items read from Sim Market; 2 matched automatically');
    const map = await admin().get(`/api/integrations/${conn._id}/items`).expect(200);
    expect(map.body.counts).toEqual({ mapped: 2, unmapped: 0, externalItems: 3 });
    const ext = await admin().get(`/api/integrations/${conn._id}/external-items`).expect(200);
    // Sorted by name: Angle Valve, Gift wrapping, Premium Faucet.
    expect(ext.body.data.map((e) => e.sku)).toEqual(['ANGLE-VALVE', 'SIM-GIFT-WRAP', 'PREMIUM-FAUCET']);
    // Matching queued a stock push.
    await queue.drain();
    const view = await admin().get(`/api/integrations/${conn._id}/simulator`).expect(200);
    const qty = Object.fromEntries(view.body.data.listings.map((l) => [l.sku, l.quantity]));
    expect(qty).toEqual({ 'ANGLE-VALVE': 4, 'PREMIUM-FAUCET': 10, 'SIM-GIFT-WRAP': 0 });
  });

  test('orders come in by fetch and by signed webhook, and move stock as they ship, cancel and return', async () => {
    const conn = await connected();
    await run(conn._id, 'items').expect(200);
    await queue.drain();

    // The starter order arrives with the first fetch: 1 x Angle Valve.
    const fetched = await run(conn._id, 'orders').expect(200);
    expect(fetched.body.data.message).toBe('1 order checked on Sim Market (1 created)');
    expect(await order('SIM-1000')).toMatchObject({ status: 'reserved' });
    expect(await balance(valve)).toEqual({ quantity: 4, reserved: 1 });
    // Fetching again changes nothing.
    expect((await run(conn._id, 'orders').expect(200)).body.data.message).toBe('0 orders checked on Sim Market');

    // A new order is pushed to StockFlow as a signed webhook.
    const created = await simulate(conn._id, 'new_order').expect(200);
    expect(created.body.data).toMatchObject({ topic: 'orders/create', delivered: 'webhook', receipt: { received: true } });
    const id = created.body.data.order.externalOrderId;
    expect(id).toBe('SIM-1001');
    await queue.drain();
    expect(await order(id)).toMatchObject({ status: 'reserved' });
    const events = await admin().get(`/api/integrations/${conn._id}/webhooks`).expect(200);
    expect(events.body.data[0]).toMatchObject({ topic: 'orders/create', status: 'processed', result: { orders: [{ externalOrderId: id, outcome: 'created' }] } });

    // Oldest open order ships; the stock leaves.
    await simulate(conn._id, 'ship_order').expect(200);
    await queue.drain();
    expect(await order('SIM-1000')).toMatchObject({ status: 'dispatched' });
    expect((await balance(valve)).quantity).toBe(3);

    // The other is cancelled; its hold is released.
    await simulate(conn._id, 'cancel_order').expect(200);
    await queue.drain();
    expect(await order(id)).toMatchObject({ status: 'cancelled' });

    // The shipped one comes back.
    await simulate(conn._id, 'return_order').expect(200);
    await queue.drain();
    expect(await order('SIM-1000')).toMatchObject({ status: 'returned' });
    expect(await balance(valve)).toEqual({ quantity: 4, reserved: 0 });

    // Nothing left to ship.
    const none = await simulate(conn._id, 'ship_order');
    expect(none.status).toBe(409);
    expect(none.body.error.code).toBe('NOTHING_TO_SIMULATE');

    const history = await admin().get(`/api/integrations/${conn._id}/history`).expect(200);
    expect(history.body.data.filter((l) => l.action === 'simulator')).toHaveLength(4);
  });

  test('an archived listing refuses stock and the refusal is shown on the item', async () => {
    const conn = await connected();
    await run(conn._id, 'items').expect(200);
    await queue.drain();
    const archived = await simulate(conn._id, 'archive_listing').expect(200);
    expect(archived.body.data).toMatchObject({ topic: 'listings/archived', delivered: null });
    const push = await run(conn._id, 'stock_push', { force: true }).expect(200);
    expect(push.body.data.message).toBe('1 stock figure sent to Sim Market; 1 refused');
    const link = await ExternalItemLink.findOne({ externalId: archived.body.data.listing.externalId }).lean();
    expect(link.pushError).toMatch(/archived on the simulated Sim Market/);
    await simulate(conn._id, 'restore_listing').expect(200);
    // The refused item is sent again even without "force".
    expect((await run(conn._id, 'stock_push').expect(200)).body.data.message).toBe('1 stock figure sent to Sim Market; 1 unchanged');
  });

  test('webhooks need the per-connection signature; the simulator is only for Simulated mode', async () => {
    const conn = await connected();
    const body = JSON.stringify({ order: { externalOrderId: 'FAKE-1', status: 'open', lines: [{ sku: 'PREMIUM-FAUCET', quantity: 9 }] } });
    const path = new URL(conn.webhookUrl).pathname;
    const forged = await request(app).post(path).set('content-type', 'application/json').set('x-simulator-topic', 'orders/create')
      .set('x-simulator-signature', simulator.sign(Buffer.from(body), 'guessed-secret')).send(body);
    expect(forged.status).toBe(401);
    // Signed with this connection's own secret it is accepted.
    await request(app).post(path).set('content-type', 'application/json').set('x-simulator-topic', 'orders/create').set('x-simulator-event-id', 'e1')
      .set('x-simulator-signature', simulator.sign(Buffer.from(body), simulator.secretFor(conn._id))).send(body).expect(200);

    await admin().patch(`/api/integrations/${conn._id}`).send({ mode: 'sandbox' }).expect(200);
    const refused = await simulate(conn._id, 'new_order');
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('SIMULATED_ONLY');
    // Changing mode started afresh: the pretend shop was thrown away.
    expect(await SimulatedChannel.countDocuments({ connection: conn._id })).toBe(0);
    await admin().post(`/api/integrations/${conn._id}/simulate`).send({ event: 'explode' }).expect(400);
  });

  test('viewers cannot use it and another company cannot reach it', async () => {
    const conn = await connected();
    await api(w.managerU1.token).post(`/api/integrations/${conn._id}/simulate`).send({ event: 'new_order' }).expect(200);
    await api(w.viewer.token).get(`/api/integrations/${conn._id}/simulator`).expect(403);
    const other = await Tenant.create({ name: 'Other Co', state: 'KA', subscription: { status: 'active', plan: 'business', currentPeriodStart: new Date('2024-01-01'), currentPeriodEnd: new Date('2099-01-01') } });
    const outsider = await withTenant(other._id, () => createUser({ role: 'admin' }));
    await api(outsider.token).get(`/api/integrations/${conn._id}/simulator`).expect(404);
    await api(outsider.token).post(`/api/integrations/${conn._id}/simulate`).send({ event: 'new_order' }).expect(404);
  });
});
