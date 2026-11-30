// Purchase orders and goods receipts, including partial and over-receipt.

const { useDatabase } = require('../helpers/db');
const { api, twoUnitWorld, product } = require('../helpers/factory');
const { Inventory, PurchaseOrder, MaterialReceipt, StockMovement } = require('../../backend/src/models');

useDatabase();

describe('purchasing and goods receipt', () => {
  let w;
  let brass;
  let cartridge;

  beforeEach(async () => {
    w = await twoUnitWorld();
    brass = await product(w.u2, { name: 'Brass Rod', type: 'raw_material', codePrefix: 'R', uom: 'kg' }, w.admin);
    cartridge = await product(w.u2, { name: 'Ceramic Cartridge', type: 'raw_material', codePrefix: 'R' }, w.admin);
  });

  const createPO = (token = w.managerU2.token, lines = [{ product: String(brass._id), quantity: 100, unitPrice: 540 }]) =>
    api(token).post('/api/purchases').send({ unit: String(w.u2._id), supplier: String(w.supplier._id), lines });

  const receive = (po, lines, token = w.operatorU2.token) =>
    api(token).post('/api/receipts').send({ purchaseOrder: po, lines });

  const stockOf = async (item) => (await Inventory.findOne({ product: item._id })).quantity;

  test('a new supplier skips codes already typed in by hand (SUP-0001 exists)', async () => {
    const res = await api(w.admin.token).post('/api/suppliers').send({ name: 'Auto Numbered Co' }).expect(201);
    expect(res.body.data.code).toBe('SUP-0002');
    const next = await api(w.admin.token).post('/api/suppliers').send({ name: 'Next Co' }).expect(201);
    expect(next.body.data.code).toBe('SUP-0003');
    const cust = await api(w.admin.token).post('/api/customers').send({ name: 'Auto Customer' }).expect(201);
    expect(cust.body.data.code).toBe('CUS-0002');
  });

  test('creates numbered POs per unit with a computed subtotal', async () => {
    const res = await createPO(undefined, [
      { product: String(brass._id), quantity: 100, unitPrice: 540 },
      { product: String(cartridge._id), quantity: 60, unitPrice: 138.5 },
    ]);
    expect(res.status).toBe(201);
    expect(res.body.data.number).toBe('PO-U2-00001');
    expect(res.body.data.subtotal).toBe(62310);
    expect(res.body.data.status).toBe('open');
  });

  test('partial then full receipt updates stock and PO status', async () => {
    const po = (await createPO()).body.data._id;

    const first = await receive(po, [{ product: String(brass._id), quantity: 40 }]);
    expect(first.status).toBe(201);
    expect(first.body.data.number).toBe('GRN-U2-00001');
    expect(first.body.data.lines[0].unitCost).toBe(540); // defaults to PO price
    expect(await stockOf(brass)).toBe(40);
    expect((await PurchaseOrder.findById(po)).status).toBe('partially_received');

    await receive(po, [{ product: String(brass._id), quantity: 60 }]);
    expect(await stockOf(brass)).toBe(100);
    expect((await PurchaseOrder.findById(po)).status).toBe('received');
  });

  test('receiving more than outstanding is rejected and changes nothing', async () => {
    const po = (await createPO()).body.data._id;
    await receive(po, [{ product: String(brass._id), quantity: 90 }]);

    const res = await receive(po, [{ product: String(brass._id), quantity: 11 }]);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('OVER_RECEIPT');
    expect(await stockOf(brass)).toBe(90);
  });

  test('a bad line rolls back the whole receipt', async () => {
    const po = (await createPO(undefined, [
      { product: String(brass._id), quantity: 100, unitPrice: 540 },
      { product: String(cartridge._id), quantity: 10, unitPrice: 140 },
    ])).body.data._id;

    // second line over-receives: the first line's stock must not stick
    const res = await receive(po, [
      { product: String(brass._id), quantity: 100 },
      { product: String(cartridge._id), quantity: 999 },
    ]);
    expect(res.status).toBe(400);
    expect(await stockOf(brass)).toBe(0);
    expect(await MaterialReceipt.countDocuments()).toBe(0);
    expect(await StockMovement.countDocuments()).toBe(0);
    const fresh = await PurchaseOrder.findById(po);
    expect(fresh.lines.every((l) => l.receivedQuantity === 0)).toBe(true);
  });

  test('two simultaneous receipts cannot over-receive the same PO line', async () => {
    const po = (await createPO()).body.data._id;
    const results = await Promise.all([
      receive(po, [{ product: String(brass._id), quantity: 70 }]),
      receive(po, [{ product: String(brass._id), quantity: 70 }]),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
    expect(await stockOf(brass)).toBe(70);
  });

  test('a PO cannot contain another unit\'s items', async () => {
    const u1Item = await product(w.u1, { name: 'Angle Valve', codePrefix: 'A' }, w.admin);
    const res = await createPO(w.admin.token, [{ product: String(u1Item._id), quantity: 5, unitPrice: 10 }]);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('UNIT_MISMATCH');
  });

  test('duplicate lines for the same item are rejected', async () => {
    const res = await createPO(undefined, [
      { product: String(brass._id), quantity: 1, unitPrice: 1 },
      { product: String(brass._id), quantity: 2, unitPrice: 1 },
    ]);
    expect(res.body.error.code).toBe('DUPLICATE_LINE');
  });

  test('cancel only before receiving, close only after a partial receipt', async () => {
    const po = (await createPO()).body.data._id;
    expect((await api(w.managerU2.token).post(`/api/purchases/${po}/close`)).status).toBe(400);
    await receive(po, [{ product: String(brass._id), quantity: 10 }]);
    expect((await api(w.managerU2.token).post(`/api/purchases/${po}/cancel`)).status).toBe(400);
    const closed = await api(w.managerU2.token).post(`/api/purchases/${po}/close`);
    expect(closed.body.data.status).toBe('closed');
    expect((await receive(po, [{ product: String(brass._id), quantity: 1 }])).status).toBe(400);
  });

  test('pending filter lists open and partially received orders', async () => {
    const a = (await createPO()).body.data._id;
    await createPO();
    await receive(a, [{ product: String(brass._id), quantity: 100 }]);
    const res = await api(w.managerU2.token).get('/api/purchases?pending=true');
    expect(res.body.data).toHaveLength(1);
  });
});
