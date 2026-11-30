// End-to-end story across two units: buy materials, receive, manufacture,
// transfer, sell - checks every unit's stock balance after each step.

const { useDatabase } = require('../helpers/db');
const { api, twoUnitWorld } = require('../helpers/factory');

useDatabase();

// The exact walkthrough from the project brief, driven only through the HTTP API:
//   U2 buys 100 raw material units, consumes 20 to make 10 finished products,
//   transfers 5 to U1, and U1 receives them. The units' stock never mixes.
test('brief scenario: purchase -> manufacture -> transfer -> receive -> sell', async () => {
  const w = await twoUnitWorld();
  const admin = api(w.admin.token);
  const u2 = api(w.managerU2.token);
  const u1 = api(w.managerU1.token);
  const U1 = String(w.u1._id);
  const U2 = String(w.u2._id);

  // Item master: identical product, unit-specific codes
  const mk = async (body) => (await admin.post('/api/products').send(body)).body.data;
  const brass = await mk({ unit: U2, name: 'Brass Rod', type: 'raw_material', codePrefix: 'R', uom: 'kg' });
  const faucetU2 = await mk({ unit: U2, name: 'Premium Faucet', type: 'finished_good', codePrefix: 'F', sellingPrice: 3200 });
  const faucetU1 = await mk({ unit: U1, name: 'Premium Faucet', type: 'finished_good', codePrefix: 'F', sellingPrice: 3450 });
  expect([brass.code, faucetU2.code, faucetU1.code]).toEqual(['U2-R001', 'U2-F001', 'U1-F001']);

  // 1. U2 purchases 100 units of raw material
  const po = (await u2.post('/api/purchases').send({ unit: U2, supplier: String(w.supplier._id), lines: [{ product: brass._id, quantity: 100, unitPrice: 540 }] })).body.data;
  expect((await api(w.operatorU2.token).post('/api/receipts').send({ purchaseOrder: po._id, lines: [{ product: brass._id, quantity: 100 }] })).status).toBe(201);

  // 2-4. Consumes 20 to produce 10
  const bom = (await u2.post('/api/bom').send({ unit: U2, product: faucetU2._id, components: [{ product: brass._id, quantity: 2 }] })).body.data;
  const mo = (await u2.post('/api/production').send({ unit: U2, bom: bom._id, quantity: 10 })).body.data;
  await u2.post(`/api/production/${mo._id}/start`);
  const done = await u2.post(`/api/production/${mo._id}/complete`).send({});
  expect(done.body.data.materials[0].consumedQuantity).toBe(20);

  // 5. Transfer 5 finished products to U1
  const tr = (await u2.post('/api/transfers').send({ fromUnit: U2, toUnit: U1, dispatch: true, lines: [{ product: faucetU2._id, quantity: 5 }] })).body.data;

  // 6. U1 receives
  expect((await u1.post(`/api/transfers/${tr._id}/receive`)).status).toBe(200);

  // Balances per unit
  const stock = async (unit) => {
    const rows = (await admin.get(`/api/inventory?unit=${unit}`)).body.data;
    return Object.fromEntries(rows.map((r) => [r.product.code, r.quantity]));
  };
  expect(await stock(U2)).toEqual({ 'U2-R001': 80, 'U2-F001': 5 });
  expect(await stock(U1)).toEqual({ 'U1-F001': 5 });

  // U1 sells 3 of its own; U2's 5 are untouched
  const so = (await u1.post('/api/sales').send({ unit: U1, customer: String(w.customer._id), lines: [{ product: faucetU1._id, quantity: 3 }] })).body.data;
  await u1.post(`/api/sales/${so._id}/dispatch`);
  expect(await stock(U1)).toEqual({ 'U1-F001': 2 });
  expect((await stock(U2))['U2-F001']).toBe(5);

  // Full traceability in U2's ledger
  const ledger = (await u2.get(`/api/inventory/movements?unit=${U2}&limit=50`)).body.data.map((m) => `${m.type} ${m.product.code} ${m.quantity}`).reverse();
  expect(ledger).toEqual([
    'PURCHASE_RECEIPT U2-R001 100',
    'PRODUCTION_CONSUMPTION U2-R001 -20',
    'PRODUCTION_OUTPUT U2-F001 10',
    'TRANSFER_OUT U2-F001 -5',
  ]);

  // Reports agree with the ledger
  const valuation = (await admin.get('/api/reports/stock')).body.data;
  const u2Value = valuation.byUnit.find((u) => u.unitCode === 'U2').value;
  expect(u2Value).toBe(80 * 540 + 5 * 1080); // faucets carry 2 kg x 540 of material cost

  const dash = (await admin.get('/api/dashboard')).body.data;
  expect(dash.totals.products).toBe(3);
  expect(dash.manufacturing.produced30d).toBe(10);
});
