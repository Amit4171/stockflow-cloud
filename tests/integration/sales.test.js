// Sales orders, dispatch, invoicing (only once), payment and invoice limits.

const { useDatabase } = require('../helpers/db');
const { api, twoUnitWorld, product, stockUp } = require('../helpers/factory');
const { Inventory, Invoice } = require('../../backend/src/models');

useDatabase();

describe('sales orders and invoices', () => {
  let w;
  let faucet;
  let mixer;

  beforeEach(async () => {
    w = await twoUnitWorld();
    faucet = await product(w.u1, { name: 'Premium Faucet', codePrefix: 'F', sellingPrice: 3450 }, w.admin);
    mixer = await product(w.u1, { name: 'Kitchen Mixer', codePrefix: 'K', sellingPrice: 5990 }, w.admin);
  });

  const mgr = () => api(w.managerU1.token);
  const qty = async (item) => (await Inventory.findOne({ product: item._id })).quantity;
  const order = (lines, extra = {}) =>
    mgr().post('/api/sales').send({ unit: String(w.u1._id), customer: String(w.customer._id), lines, ...extra });

  test('order uses list prices, stock only drops at dispatch', async () => {
    await stockUp(w.u1, faucet, 10, 1400);
    const res = await order([{ product: String(faucet._id), quantity: 3 }]);
    expect(res.body.data).toMatchObject({ number: 'SO-U1-00001', status: 'confirmed', subtotal: 10350 });
    expect(await qty(faucet)).toBe(10);

    const dispatched = await mgr().post(`/api/sales/${res.body.data._id}/dispatch`);
    expect(dispatched.body.data.status).toBe('dispatched');
    expect(dispatched.body.data.lines[0].unitCost).toBe(1400);
    expect(await qty(faucet)).toBe(7);
  });

  test('dispatch fails atomically when one line is short', async () => {
    await stockUp(w.u1, faucet, 10);
    await stockUp(w.u1, mixer, 1);
    const { body } = await order([{ product: String(faucet._id), quantity: 2 }, { product: String(mixer._id), quantity: 2 }]);
    const res = await mgr().post(`/api/sales/${body.data._id}/dispatch`);
    expect(res.status).toBe(409);
    expect(await qty(faucet)).toBe(10);
  });

  test('invoice totals include GST and the order is linked', async () => {
    await stockUp(w.u1, faucet, 10);
    await stockUp(w.u1, mixer, 10);
    const { body } = await order([
      { product: String(faucet._id), quantity: 2 },
      { product: String(mixer._id), quantity: 1, unitPrice: 5800 },
    ]);
    await mgr().post(`/api/sales/${body.data._id}/dispatch`);
    const inv = await mgr().post(`/api/sales/${body.data._id}/invoice`).send({ dueInDays: 15 });

    expect(inv.status).toBe(201);
    expect(inv.body.data).toMatchObject({ number: 'INV-U1-00001', subtotal: 12700, taxRate: 18, taxAmount: 2286, total: 14986, status: 'unpaid' });
    const so = await mgr().get(`/api/sales/${body.data._id}`);
    expect(so.body.data.status).toBe('invoiced');
    expect(so.body.data.invoice.number).toBe('INV-U1-00001');
  });

  test('cannot invoice before dispatch', async () => {
    const { body } = await order([{ product: String(faucet._id), quantity: 1 }]);
    const res = await mgr().post(`/api/sales/${body.data._id}/invoice`).send({});
    expect(res.status).toBe(400);
  });

  test('an order is invoiced exactly once under concurrent requests', async () => {
    await stockUp(w.u1, faucet, 5);
    const { body } = await order([{ product: String(faucet._id), quantity: 1 }]);
    await mgr().post(`/api/sales/${body.data._id}/dispatch`);
    const results = await Promise.all(Array.from({ length: 4 }, () => mgr().post(`/api/sales/${body.data._id}/invoice`).send({})));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await Invoice.countDocuments()).toBe(1);
  });

  test('cancel only before dispatch; dispatched orders are outstanding until invoiced', async () => {
    await stockUp(w.u1, faucet, 5);
    const a = (await order([{ product: String(faucet._id), quantity: 1 }])).body.data;
    const b = (await order([{ product: String(faucet._id), quantity: 1 }])).body.data;
    await mgr().post(`/api/sales/${a._id}/dispatch`);

    expect((await mgr().post(`/api/sales/${a._id}/cancel`)).status).toBe(400);
    expect((await mgr().post(`/api/sales/${b._id}/cancel`)).body.data.status).toBe('cancelled');

    const outstanding = await mgr().get('/api/sales?outstanding=true');
    expect(outstanding.body.data.map((s) => s.number)).toEqual([a.number]);
  });

  test('raw materials cannot be sold', async () => {
    const brass = await product(w.u1, { name: 'Brass', type: 'raw_material', codePrefix: 'R' }, w.admin);
    const res = await order([{ product: String(brass._id), quantity: 1, unitPrice: 10 }]);
    expect(res.body.error.code).toBe('INVALID_PRODUCT_TYPE');
  });

  test('marking paid', async () => {
    await stockUp(w.u1, faucet, 5);
    const { body } = await order([{ product: String(faucet._id), quantity: 1 }]);
    await mgr().post(`/api/sales/${body.data._id}/dispatch`);
    const inv = (await mgr().post(`/api/sales/${body.data._id}/invoice`).send({})).body.data;
    expect((await mgr().post(`/api/invoices/${inv._id}/pay`)).body.data.status).toBe('paid');
    expect((await mgr().post(`/api/invoices/${inv._id}/pay`)).status).toBe(400);
  });
});
