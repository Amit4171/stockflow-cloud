// Stage 7: the real Shopify, Amazon and Flipkart connectors, end to end in
// Simulated mode through the API. Each uses its provider's own id formats;
// Shopify's simulated events arrive as genuine Shopify-format webhooks
// (X-Shopify-Hmac-Sha256, REST order JSON), so its real signature check and
// parser run. Amazon and Flipkart have no address-based webhooks, so their
// orders arrive by the timed fetch.

const request = require('supertest');
const { useDatabase } = require('../helpers/db');
const { app, api, twoUnitWorld, product, stockUp } = require('../helpers/factory');
const models = require('../../backend/src/models');
const registry = require('../../backend/src/integrations');
const shopifyClient = require('../../backend/src/integrations/shopify/client');
const jobs = require('../../backend/src/jobs');
const queue = require('../../backend/src/queues');

const { ChannelOrder, Inventory } = models;

useDatabase();

const CASES = [
  { provider: 'shopify', label: 'Shopify', webhooks: true, listing: /^gid:\/\/shopify\/ProductVariant\/\d+$/, order: /^\d{10}$/ },
  { provider: 'amazon', label: 'Amazon', webhooks: false, listing: /^SIM-ASIN-\d{4}$/, order: /^\d{3}-\d{7}-\d{7}$/ },
  { provider: 'flipkart', label: 'Flipkart', webhooks: false, listing: /^SIM-FK-SKU-\d+$/, order: /^\d{14}$/ },
];

describe('Shopify, Amazon and Flipkart in Simulated mode (Stage 7)', () => {
  let w;
  let valve;
  const admin = () => api(w.admin.token);
  const run = (id, task) => admin().post(`/api/integrations/${id}/run`).send({ task });
  const simulate = (id, event) => admin().post(`/api/integrations/${id}/simulate`).send({ event });
  const balance = async (p) => (await Inventory.find({ product: p._id }).lean()).reduce((s, r) => ({ quantity: s.quantity + r.quantity, reserved: s.reserved + r.reserved }), { quantity: 0, reserved: 0 });

  beforeAll(() => jobs.registerAll());

  beforeEach(async () => {
    w = await twoUnitWorld();
    const faucet = await product(w.u1, { name: 'Premium Faucet', codePrefix: 'F', catalogKey: 'PREMIUM-FAUCET' }, w.admin);
    valve = await product(w.u1, { name: 'Angle Valve', codePrefix: 'A', catalogKey: 'ANGLE-VALVE' }, w.admin);
    await stockUp(w.u1, faucet, 10, 1000);
    await stockUp(w.u1, valve, 4, 200);
  });

  test('all three are registered with what a live connection needs', async () => {
    const res = await admin().get('/api/integrations/providers').expect(200);
    const byId = Object.fromEntries(res.body.data.map((p) => [p.id, p]));
    for (const c of CASES) {
      expect(byId[c.provider]).toMatchObject({ label: c.label, kind: 'api', modes: ['simulated', 'sandbox', 'live'], simulator: true, docs: `docs/integrations/${c.provider}.md` });
      expect(byId[c.provider].liveRequirements.length).toBeGreaterThan(3);
      // Secrets are never shown back, so they are marked secret.
      expect(byId[c.provider].credentialFields.filter((f) => f.secret).length).toBeGreaterThan(0);
    }
    expect(byId.shopify.capabilities).toContain('webhooks');
    expect(byId.amazon.capabilities).not.toContain('webhooks');
  });

  test.each(CASES)('$label: items, stock, and an order\'s whole life', async (c) => {
    // The pretend shop's starter order is number 1000; new ones follow.
    const { orderId } = registry.get(c.provider).simulator;
    c.starter = orderId(1000);
    c.next = orderId(1001);
    expect(c.starter).toMatch(c.order);
    const created = await admin().post('/api/integrations').send({ provider: c.provider, name: `${c.label} shop`, units: [w.u1._id] }).expect(201);
    const conn = created.body.data;
    expect(Boolean(conn.webhookUrl)).toBe(c.webhooks);
    await queue.drain();
    const got = await admin().get(`/api/integrations/${conn._id}`).expect(200);
    expect(got.body.data).toMatchObject({ state: 'connected', mode: 'simulated', pendingExternalConfiguration: true });
    expect(got.body.data.sync.test.lastMessage).toBe(`Simulated ${c.label} answered: 3 listings, 1 orders`);

    expect((await run(conn._id, 'items').expect(200)).body.data.message).toBe(`3 items read from ${c.label}; 2 matched automatically`);
    await queue.drain();
    const view = (await admin().get(`/api/integrations/${conn._id}/simulator`).expect(200)).body.data;
    for (const l of view.listings) expect(l.externalId).toMatch(c.listing);
    expect(Object.fromEntries(view.listings.map((l) => [l.sku, l.quantity]))).toEqual({ 'PREMIUM-FAUCET': 10, 'ANGLE-VALVE': 4, 'SIM-GIFT-WRAP': 0 });

    const order = (id) => ChannelOrder.findOne({ channel: c.provider, externalOrderId: id }).lean();
    // Events reach StockFlow by signed webhook (Shopify) or the next fetch.
    const deliver = async (event) => {
      const res = await simulate(conn._id, event).expect(200);
      expect(res.body.data.delivered).toBe(c.webhooks ? 'webhook' : 'next_fetch');
      if (c.webhooks) await queue.drain();
      else await run(conn._id, 'orders').expect(200);
      return res.body.data;
    };

    expect((await run(conn._id, 'orders').expect(200)).body.data.message).toBe(`1 order checked on ${c.label} (1 created)`);
    expect(await order(c.starter)).toMatchObject({ status: 'reserved' });
    expect(await balance(valve)).toEqual({ quantity: 4, reserved: 1 });

    const made = await deliver('new_order');
    expect(made.order.externalOrderId).toBe(c.next);
    expect(await order(c.next)).toMatchObject({ status: 'reserved' });

    await deliver('ship_order');
    expect(await order(c.starter)).toMatchObject({ status: 'dispatched' });
    await deliver('cancel_order');
    expect(await order(c.next)).toMatchObject({ status: 'cancelled' });
    await deliver('return_order');
    expect(await order(c.starter)).toMatchObject({ status: 'returned' });
    expect(await balance(valve)).toEqual({ quantity: 4, reserved: 0 });

    if (c.webhooks) {
      const inbox = (await admin().get(`/api/integrations/${conn._id}/webhooks`).expect(200)).body.data;
      expect(inbox.map((e) => e.topic).sort()).toEqual(['orders/cancelled', 'orders/create', 'orders/fulfilled', 'orders/updated']);
      expect(inbox.every((e) => e.status === 'processed')).toBe(true);
    }
  });

  test('Shopify webhooks need the right HMAC; a replayed delivery is applied once', async () => {
    const conn = (await admin().post('/api/integrations').send({ provider: 'shopify', name: 'Shop', units: [w.u1._id] }).expect(201)).body.data;
    await queue.drain();
    await run(conn._id, 'items').expect(200);
    const listing = (await admin().get(`/api/integrations/${conn._id}/simulator`).expect(200)).body.data.listings.find((l) => l.sku === 'ANGLE-VALVE');
    const variantId = Number(listing.externalId.split('/').pop());
    const raw = Buffer.from(JSON.stringify({ id: 7001, created_at: '2026-11-12T05:00:00Z', updated_at: '2026-11-12T05:00:00Z', cancelled_at: null, fulfillment_status: null, line_items: [{ sku: 'ANGLE-VALVE', quantity: 2, variant_id: variantId, price: '250.00' }], refunds: [] }));
    const path = new URL(conn.webhookUrl).pathname;
    const send = (signature) => request(app).post(path).set('content-type', 'application/json').set('x-shopify-topic', 'orders/create')
      .set('x-shopify-webhook-id', 'delivery-1').set('x-shopify-hmac-sha256', signature).send(raw.toString());

    expect((await send(shopifyClient.sign(raw, 'not-the-secret'))).status).toBe(401);
    // Simulated mode signs with this connection's simulator secret, so only
    // a request signed with it is accepted.
    const { secretFor } = require('../../backend/src/integrations/core/simulator');
    await send(shopifyClient.sign(raw, secretFor(conn._id))).expect(200);
    await send(shopifyClient.sign(raw, secretFor(conn._id))).expect(200);
    await queue.drain();
    expect(await ChannelOrder.countDocuments({ channel: 'shopify', externalOrderId: '7001' })).toBe(1);
    expect(await balance(valve)).toEqual({ quantity: 4, reserved: 2 });
  });

  test('live and sandbox connections stay "pending external configuration" until credentials are saved', async () => {
    for (const c of CASES) {
      const conn = (await admin().post('/api/integrations').send({ provider: c.provider, name: `${c.label} live`, units: [w.u1._id], mode: 'live' }).expect(201)).body.data;
      expect(conn).toMatchObject({ state: 'pending_configuration', pendingExternalConfiguration: true, settings: { stockPushEnabled: false, orderImportEnabled: false } });
      const missing = conn.configuration.missing.join(' | ');
      for (const f of registry.get(c.provider).credentialFields.filter((x) => (x.requiredIn || []).includes('live'))) expect(missing).toContain(f.label);
      const refused = await run(conn._id, 'test');
      expect(refused.status).toBeGreaterThanOrEqual(400);
    }
  });
});
