// integrations/core/orderSync.js: how a channel's view of an order is
// applied to StockFlow. Every connector depends on these rules, and the same
// order arrives many times (each poll, each webhook, provider retries), so
// repeats must change nothing and late or odd reports must be safe.

const { useDatabase } = require('../helpers/db');
const { api, twoUnitWorld, product, stockUp } = require('../helpers/factory');
const { ChannelOrder, Inventory, IntegrationConnection, ExternalItemLink } = require('../../backend/src/models');
require('../../backend/src/integrations');
const { applyOrder } = require('../../backend/src/integrations/core/orderSync');
const queue = require('../../backend/src/queues');
const jobs = require('../../backend/src/jobs');

useDatabase();

describe('orderSync.applyOrder', () => {
  let w;
  let conn;
  let valve;
  let faucet;
  const balance = async (p) => (await Inventory.find({ product: p._id }).lean()).reduce((s, r) => ({ quantity: s.quantity + r.quantity, reserved: s.reserved + r.reserved }), { quantity: 0, reserved: 0 });
  const order = (id) => ChannelOrder.findOne({ channel: 'amazon', externalOrderId: id }).lean();
  const o = (id, status, lines, extra = {}) => ({ externalOrderId: id, status, lines, placedAt: new Date(), updatedAt: new Date(), ...extra });

  beforeAll(() => jobs.registerAll());

  beforeEach(async () => {
    w = await twoUnitWorld();
    valve = await product(w.u1, { name: 'Angle Valve', codePrefix: 'A', catalogKey: 'ANGLE-VALVE' }, w.admin);
    faucet = await product(w.u1, { name: 'Premium Faucet', codePrefix: 'F', catalogKey: 'PREMIUM-FAUCET' }, w.admin);
    await stockUp(w.u1, valve, 5);
    const res = await api(w.admin.token).post('/api/integrations').send({ provider: 'amazon', name: 'Amazon', units: [w.u1._id] }).expect(201);
    await queue.drain();
    conn = await IntegrationConnection.findById(res.body.data._id).lean();
  });

  test('a new order reserves stock; the same report again changes nothing', async () => {
    const report = o('A-1', 'open', [{ sku: 'angle-valve', quantity: 2, unitPrice: 100 }]);
    expect(await applyOrder(conn, report)).toEqual({ outcome: 'created', steps: ['created'] });
    expect(await applyOrder(conn, report)).toEqual({ outcome: 'unchanged', steps: [] });
    expect(await balance(valve)).toEqual({ quantity: 5, reserved: 2 });
  });

  test('a mapped listing id wins over the SKU on the order line', async () => {
    await ExternalItemLink.create({ connection: conn._id, unit: w.u1._id, externalId: 'LISTING-9', product: faucet._id });
    await stockUp(w.u1, faucet, 3);
    await applyOrder(conn, o('A-2', 'open', [{ externalId: 'LISTING-9', sku: 'SELLER-OWN-CODE', quantity: 1 }]));
    expect((await order('A-2')).lines[0]).toMatchObject({ product: faucet._id, quantity: 1 });
    expect(await balance(faucet)).toEqual({ quantity: 3, reserved: 1 });
  });

  test('first seen already shipped: reserved and dispatched in one go', async () => {
    expect(await applyOrder(conn, o('A-3', 'shipped', [{ sku: 'ANGLE-VALVE', quantity: 1 }]))).toEqual({ outcome: 'dispatched', steps: ['created', 'dispatched'] });
    expect(await balance(valve)).toEqual({ quantity: 4, reserved: 0 });
  });

  test('cancelled before StockFlow saw it, or a line-less return for an unknown order: ignored', async () => {
    expect((await applyOrder(conn, o('A-4', 'cancelled', [{ sku: 'ANGLE-VALVE', quantity: 1 }]))).outcome).toBe('ignored');
    expect((await applyOrder(conn, o('A-5', 'returned', [], { returnLines: [{ quantity: 1 }] }))).outcome).toBe('ignored');
    expect(await ChannelOrder.countDocuments()).toBe(0);
  });

  test('cancelled after dispatch needs a person; nothing is undone automatically', async () => {
    await applyOrder(conn, o('A-6', 'shipped', [{ sku: 'ANGLE-VALVE', quantity: 1 }]));
    const res = await applyOrder(conn, o('A-6', 'cancelled', []));
    expect(res).toMatchObject({ outcome: 'needs_attention', note: expect.stringContaining('after it was dispatched') });
    expect((await order('A-6')).status).toBe('dispatched');
  });

  test('a return line without a SKU fits a one-line order, up to the quantity returned', async () => {
    await applyOrder(conn, o('A-7', 'shipped', [{ sku: 'ANGLE-VALVE', quantity: 3 }]));
    expect(await balance(valve)).toEqual({ quantity: 2, reserved: 0 });
    expect((await applyOrder(conn, o('A-7', 'returned', [], { returnLines: [{ quantity: 1 }] }))).outcome).toBe('returned');
    expect(await order('A-7')).toMatchObject({ status: 'partially_returned' });
    expect((await balance(valve)).quantity).toBe(3);
    // The same return report again changes nothing.
    expect((await applyOrder(conn, o('A-7', 'returned', [], { returnLines: [{ quantity: 1 }] }))).outcome).toBe('unchanged');
    expect((await balance(valve)).quantity).toBe(3);
    // A later second return: totals are running totals, so 1 more comes back.
    expect((await applyOrder(conn, o('A-7', 'returned', [], { returnLines: [{ quantity: 2 }] }))).outcome).toBe('returned');
    expect((await balance(valve)).quantity).toBe(4);
  });

  test('return lines for the same SKU from several refunds add up, other lines untouched', async () => {
    await stockUp(w.u1, faucet, 4);
    await applyOrder(conn, o('A-9', 'shipped', [{ sku: 'ANGLE-VALVE', quantity: 2 }, { sku: 'PREMIUM-FAUCET', quantity: 2 }]));
    const res = await applyOrder(conn, o('A-9', 'returned', [], { returnLines: [{ sku: 'ANGLE-VALVE', quantity: 1 }, { sku: 'angle-valve', quantity: 1 }] }));
    expect(res.outcome).toBe('returned');
    const after = await order('A-9');
    expect(after.status).toBe('partially_returned');
    expect(after.lines.map((l) => [l.sku, l.returnedQuantity])).toEqual([['ANGLE-VALVE', 2], ['PREMIUM-FAUCET', 0]]);
  });

  test('a short order that ships without stock on record asks a person to check the count', async () => {
    await applyOrder(conn, o('A-8', 'open', [{ sku: 'ANGLE-VALVE', quantity: 9 }]));
    expect((await order('A-8')).status).toBe('short');
    const res = await applyOrder(conn, o('A-8', 'shipped', [{ sku: 'ANGLE-VALVE', quantity: 9 }]));
    expect(res).toMatchObject({ outcome: 'needs_attention', note: expect.stringContaining('does not have the stock') });
  });
});
