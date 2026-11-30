// Stock engine: receive, issue, reserve, no negative stock, concurrency, ledger.

const { useDatabase } = require('../helpers/db');
const { api, twoUnitWorld, product, stockUp } = require('../helpers/factory');
const { Inventory, StockMovement } = require('../../backend/src/models');
const inventory = require('../../backend/src/inventory/inventoryService');
const { runInTransaction } = require('../../backend/src/utils/transaction');

useDatabase();

describe('inventory engine', () => {
  let w;
  let faucetU1;
  let faucetU2;

  beforeEach(async () => {
    w = await twoUnitWorld();
    faucetU1 = await product(w.u1, { name: 'Premium Faucet', codePrefix: 'F' }, w.admin);
    faucetU2 = await product(w.u2, { name: 'Premium Faucet', codePrefix: 'F' }, w.admin);
  });

  const issue = (unit, item, quantity) =>
    runInTransaction((session) => inventory.issueStock({ unitId: unit._id, productId: item._id, quantity, type: 'SALES_DISPATCH', session }));

  test('concurrent withdrawals never oversell or go negative', async () => {
    await stockUp(w.u1, faucetU1, 10);

    const results = await Promise.allSettled(Array.from({ length: 10 }, () => issue(w.u1, faucetU1, 3)));
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected');

    expect(ok).toHaveLength(3);
    expect(failed.every((r) => r.reason.code === 'INSUFFICIENT_STOCK')).toBe(true);

    const row = await Inventory.findOne({ product: faucetU1._id });
    expect(row.quantity).toBe(1);
    // the ledger agrees with the balance
    const movements = await StockMovement.find({ product: faucetU1._id });
    expect(movements.reduce((s, m) => s + m.quantity, 0)).toBe(1);
  });

  test('stock in one unit is never touched by operations in another', async () => {
    await stockUp(w.u1, faucetU1, 50);
    await stockUp(w.u2, faucetU2, 5);
    await expect(issue(w.u2, faucetU2, 6)).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    expect((await Inventory.findOne({ product: faucetU1._id })).quantity).toBe(50);
  });

  test('using one unit\'s item id with another unit is refused', async () => {
    await stockUp(w.u1, faucetU1, 10);
    await expect(issue(w.u2, faucetU1, 1)).rejects.toMatchObject({ code: 'UNIT_MISMATCH' });
    await expect(stockUp(w.u2, faucetU1, 1)).rejects.toMatchObject({ code: 'UNIT_MISMATCH' });
  });

  test('moving average cost is recalculated on receipt and unchanged by issues', async () => {
    await stockUp(w.u2, faucetU2, 100, 10);
    await stockUp(w.u2, faucetU2, 50, 16);
    let row = await Inventory.findOne({ product: faucetU2._id });
    expect(row.avgCost).toBe(12); // (100*10 + 50*16) / 150

    await issue(w.u2, faucetU2, 150);
    await stockUp(w.u2, faucetU2, 10, 20);
    row = await Inventory.findOne({ product: faucetU2._id });
    expect(row.avgCost).toBe(20); // empty shelf resets to the new cost
  });

  test('fractional quantities do not drift', async () => {
    await stockUp(w.u2, faucetU2, 0.3);
    await issue(w.u2, faucetU2, 0.1);
    await issue(w.u2, faucetU2, 0.2);
    expect((await Inventory.findOne({ product: faucetU2._id })).quantity).toBe(0);
  });

  test('MongoDB rejects negative stock even if code bypasses the service', async () => {
    await expect(Inventory.updateOne({ product: faucetU1._id }, { $set: { quantity: -1 } })).rejects.toMatchObject({ code: 121 });
    await expect(Inventory.updateOne({ product: faucetU1._id }, { $set: { reserved: 5 } })).rejects.toMatchObject({ code: 121 });
  });

  describe('adjust endpoint', () => {
    const adjust = (token, body) => api(token).post('/api/inventory/adjust').send(body);

    test('records opening stock and a ledger entry', async () => {
      const res = await adjust(w.managerU1.token, { unit: String(w.u1._id), product: String(faucetU1._id), quantity: 25, unitCost: 1400, reason: 'Opening count', opening: true });
      expect(res.status).toBe(201);
      expect(res.body.data.quantity).toBe(25);

      const ledger = await api(w.managerU1.token).get(`/api/inventory/movements?product=${faucetU1._id}`);
      expect(ledger.body.data[0]).toMatchObject({ type: 'OPENING', quantity: 25, balanceAfter: 25, value: 35000 });
    });

    test('cannot remove more than is available', async () => {
      await stockUp(w.u1, faucetU1, 3);
      const res = await adjust(w.admin.token, { unit: String(w.u1._id), product: String(faucetU1._id), quantity: -5, reason: 'Damaged' });
      expect(res.status).toBe(409);
      expect(res.body.error.details).toMatchObject({ available: 3, requested: 5 });
    });

    test('operators and viewers cannot adjust stock', async () => {
      const body = { unit: String(w.u2._id), product: String(faucetU2._id), quantity: 5, reason: 'Found some' };
      expect((await adjust(w.operatorU2.token, body)).status).toBe(403);
      expect((await adjust(w.viewer.token, body)).status).toBe(403);
    });
  });

  test('inventory list shows each unit separately with value and low-stock flag', async () => {
    await stockUp(w.u1, faucetU1, 4, 100);
    await stockUp(w.u2, faucetU2, 40, 100);
    await api(w.admin.token).patch(`/api/products/${faucetU1._id}`).send({ reorderLevel: 5 });

    const res = await api(w.admin.token).get('/api/inventory');
    expect(res.body.data.map((r) => [r.unit.code, r.product.code, r.quantity, r.value, r.lowStock])).toEqual([
      ['U1', 'U1-F001', 4, 400, true],
      ['U2', 'U2-F001', 40, 4000, false],
    ]);
    expect(res.body.totals.value).toBe(4400);

    const low = await api(w.admin.token).get('/api/inventory/low-stock');
    expect(low.body.data.map((r) => r.product.code)).toEqual(['U1-F001']);
  });
});
