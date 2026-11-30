// Reports: numbers match what actually happened, unit access is respected,
// and the advanced reports are locked on plans without them.

const { useDatabase } = require('../helpers/db');
const { api, twoUnitWorld } = require('../helpers/factory');
const { Tenant } = require('../../backend/src/models');
const { currentTenant } = require('../../backend/src/security/tenantContext');

useDatabase();

// Buy 100 kg brass at 540 in U2, turn 20 into 10 faucets, sell 3 faucets in U1.
async function story() {
  const w = await twoUnitWorld();
  const admin = api(w.admin.token);
  const U1 = String(w.u1._id);
  const U2 = String(w.u2._id);
  const mk = async (body) => (await admin.post('/api/products').send(body)).body.data;
  const brass = await mk({ unit: U2, name: 'Brass Rod', type: 'raw_material', codePrefix: 'R', uom: 'kg' });
  const faucet = await mk({ unit: U2, name: 'Premium Faucet', type: 'finished_good', codePrefix: 'F' });
  const tap = await mk({ unit: U1, name: 'Garden Tap', type: 'finished_good', codePrefix: 'T', sellingPrice: 500 });

  const po = (await admin.post('/api/purchases').send({ unit: U2, supplier: String(w.supplier._id), lines: [{ product: brass._id, quantity: 100, unitPrice: 540 }] })).body.data;
  expect((await admin.post('/api/receipts').send({ purchaseOrder: po._id, lines: [{ product: brass._id, quantity: 100 }] })).status).toBe(201);

  const bom = (await admin.post('/api/bom').send({ unit: U2, product: faucet._id, components: [{ product: brass._id, quantity: 2 }] })).body.data;
  const mo = (await admin.post('/api/production').send({ unit: U2, bom: bom._id, quantity: 10 })).body.data;
  await admin.post(`/api/production/${mo._id}/start`);
  expect((await admin.post(`/api/production/${mo._id}/complete`).send({})).status).toBe(200);

  expect((await admin.post('/api/inventory/adjust').send({ unit: U1, product: tap._id, quantity: 10, unitCost: 300, reason: 'Opening stock' })).status).toBeLessThan(300);
  const so = (await admin.post('/api/sales').send({ unit: U1, customer: String(w.customer._id), lines: [{ product: tap._id, quantity: 3, unitPrice: 500 }] })).body.data;
  expect((await admin.post(`/api/sales/${so._id}/dispatch`)).status).toBe(200);
  return { w, admin, U1, U2 };
}

describe('reports', () => {
  test('stock valuation adds up quantity x average cost per unit', async () => {
    const { admin } = await story();
    const res = await admin.get('/api/reports/stock');
    expect(res.status).toBe(200);
    const byCode = Object.fromEntries(res.body.data.items.map((i) => [i.code, i]));
    expect(byCode['U2-R001']).toMatchObject({ quantity: 80, value: 80 * 540 });
    expect(byCode['U2-F001']).toMatchObject({ quantity: 10, value: 20 * 540 }); // cost of the brass used
    expect(byCode['U1-T001']).toMatchObject({ quantity: 7, value: 7 * 300 });
    expect(res.body.data.totalValue).toBe(80 * 540 + 20 * 540 + 7 * 300);
  });

  test('movement, purchase, manufacturing and sales reports reflect the story', async () => {
    const { admin } = await story();

    const moves = Object.fromEntries((await admin.get('/api/reports/movements')).body.data.map((m) => [m.type, m]));
    expect(moves.PURCHASE_RECEIPT.quantity).toBe(100);
    expect(moves.SALES_DISPATCH.quantity).toBe(-3);
    expect(moves.PRODUCTION_CONSUMPTION.quantity).toBe(-20);
    expect(moves.PRODUCTION_OUTPUT.quantity).toBe(10);

    const purchases = (await admin.get('/api/reports/purchases')).body.data;
    expect(purchases.receivedValue).toBe(54000);
    expect(purchases.bySupplier[0]).toMatchObject({ name: 'Shree Brass Castings', value: 54000 });

    const mfg = (await admin.get('/api/reports/manufacturing')).body.data;
    expect(mfg.byProduct[0]).toMatchObject({ code: 'U2-F001', produced: 10, avgUnitCost: 1080 });
    expect(mfg.statusCounts.completed).toBe(1);

    const sales = (await admin.get('/api/reports/sales')).body.data;
    expect(sales.byProduct[0]).toMatchObject({ code: 'U1-T001', quantity: 3, revenue: 1500, margin: 600 });
  });

  test('a unit manager only sees their own unit in reports', async () => {
    const { w } = await story();
    const res = await api(w.managerU1.token).get('/api/reports/stock');
    expect(res.status).toBe(200);
    expect(res.body.data.items.every((i) => i.unitCode === 'U1')).toBe(true);
    const sales = (await api(w.managerU2.token).get('/api/reports/sales')).body.data;
    expect(sales.byProduct).toEqual([]);
  });

  test('advanced reports need the reports module; the stock report is always there', async () => {
    const { admin } = await story();
    await Tenant.updateOne({ _id: currentTenant() }, { $set: { 'subscription.plan': 'starter' } });
    const locked = await admin.get('/api/reports/sales');
    expect(locked.status).toBe(402);
    expect(locked.body.error.code).toBe('PLAN_REQUIRED');
    expect((await admin.get('/api/reports/stock')).status).toBe(200);
    expect((await admin.get('/api/dashboard')).status).toBe(200);
  });
});
