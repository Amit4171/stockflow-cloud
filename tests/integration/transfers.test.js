// Transfers: dispatch, receive, cancel, rollback on failure, unit access.

const { useDatabase } = require('../helpers/db');
const { api, twoUnitWorld, product, stockUp } = require('../helpers/factory');
const { Inventory, StockTransfer, StockMovement, Warehouse } = require('../../backend/src/models');

useDatabase();

describe('inter-unit stock transfers', () => {
  let w;
  let faucetU1;
  let faucetU2;
  let showerU1;
  let showerU2;

  beforeEach(async () => {
    w = await twoUnitWorld();
    faucetU1 = await product(w.u1, { name: 'Premium Faucet', codePrefix: 'F' }, w.admin);
    faucetU2 = await product(w.u2, { name: 'Premium Faucet', codePrefix: 'F' }, w.admin);
    showerU1 = await product(w.u1, { name: 'Shower Set', codePrefix: 'S' }, w.admin);
    showerU2 = await product(w.u2, { name: 'Shower Set', codePrefix: 'S' }, w.admin);
  });

  const qty = async (item) => (await Inventory.findOne({ product: item._id })).quantity;
  const create = (body, token = w.managerU2.token) =>
    api(token).post('/api/transfers').send({ fromUnit: String(w.u2._id), toUnit: String(w.u1._id), ...body });

  test('dispatch moves stock out of U2, receipt moves it into U1', async () => {
    await stockUp(w.u2, faucetU2, 10, 1220);
    const created = await create({ lines: [{ product: String(faucetU2._id), quantity: 5 }] });
    expect(created.status).toBe(201);
    expect(created.body.data.number).toBe('TR-U2-00001');
    // destination resolved through the shared catalog key
    expect(created.body.data.lines[0].toProduct).toBe(String(faucetU1._id));
    expect(await qty(faucetU2)).toBe(10); // pending: nothing moved yet

    const id = created.body.data._id;
    await api(w.managerU2.token).post(`/api/transfers/${id}/dispatch`);
    expect(await qty(faucetU2)).toBe(5);
    expect(await qty(faucetU1)).toBe(0); // in transit belongs to nobody's shelf

    const received = await api(w.managerU1.token).post(`/api/transfers/${id}/receive`).send({ note: 'All good' });
    expect(received.body.data.status).toBe('received');
    expect(await qty(faucetU1)).toBe(5);

    const u1Row = await Inventory.findOne({ product: faucetU1._id });
    expect(u1Row.avgCost).toBe(1220); // cost travels with the goods

    const history = (await StockTransfer.findById(id)).history.map((h) => h.status);
    expect(history).toEqual(['pending', 'in_transit', 'received']);
  });

  test('the receiving unit can choose which of its warehouses gets the goods', async () => {
    await stockUp(w.u2, faucetU2, 10, 1220);
    const shop = await Warehouse.create({ unit: w.u1._id, code: 'SHOP', name: 'Shop floor' });
    const otherUnits = await Warehouse.create({ unit: w.u2._id, code: 'GD9', name: 'Not yours' });
    const { body } = await create({ dispatch: true, lines: [{ product: String(faucetU2._id), quantity: 4 }] });
    const url = `/api/transfers/${body.data._id}/receive`;

    // a warehouse of another unit is refused and nothing moves
    const wrong = await api(w.managerU1.token).post(url).send({ warehouse: String(otherUnits._id) });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe('WAREHOUSE_MISMATCH');

    const ok = await api(w.managerU1.token).post(url).send({ warehouse: String(shop._id) });
    expect(ok.status).toBe(200);
    expect(String((await StockTransfer.findById(body.data._id)).toWarehouse)).toBe(String(shop._id));
    const row = await Inventory.findOne({ product: faucetU1._id, warehouse: shop._id });
    expect(row.quantity).toBe(4);
    expect(row.avgCost).toBe(1220);
    const main = await Inventory.findOne({ product: faucetU1._id, warehouse: { $ne: shop._id } });
    expect(main ? main.quantity : 0).toBe(0);
    const inMove = await StockMovement.findOne({ product: faucetU1._id, type: 'TRANSFER_IN' });
    expect(String(inMove.warehouse)).toBe(String(shop._id));
  });

  test('if any line is short, nothing is dispatched', async () => {
    await stockUp(w.u2, faucetU2, 10);
    await stockUp(w.u2, showerU2, 1);

    const res = await create({
      dispatch: true,
      lines: [{ product: String(faucetU2._id), quantity: 5 }, { product: String(showerU2._id), quantity: 3 }],
    });
    expect(res.status).toBe(409);
    expect(await qty(faucetU2)).toBe(10);
    expect(await StockTransfer.countDocuments()).toBe(0);
    expect(await StockMovement.countDocuments({ type: 'TRANSFER_OUT' })).toBe(0);
  });

  test('refuses when the destination unit has no matching item', async () => {
    const valve = await product(w.u2, { name: 'Angle Valve', codePrefix: 'A' }, w.admin);
    await stockUp(w.u2, valve, 10);
    const res = await create({ lines: [{ product: String(valve._id), quantity: 1 }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('NO_DESTINATION_ITEM');
  });

  test('an explicit destination item must be the same catalog item', async () => {
    await stockUp(w.u2, faucetU2, 10);
    const res = await create({ lines: [{ product: String(faucetU2._id), quantity: 1, toProduct: String(showerU1._id) }] });
    expect(res.body.error.code).toBe('CATALOG_MISMATCH');
  });

  test('only the destination unit can confirm receipt', async () => {
    await stockUp(w.u2, faucetU2, 10);
    const { body } = await create({ dispatch: true, lines: [{ product: String(faucetU2._id), quantity: 2 }] });
    const res = await api(w.managerU2.token).post(`/api/transfers/${body.data._id}/receive`);
    expect(res.status).toBe(403);
    expect(await qty(faucetU1)).toBe(0);
  });

  test('receipt cannot be confirmed twice, even concurrently', async () => {
    await stockUp(w.u2, faucetU2, 10);
    const { body } = await create({ dispatch: true, lines: [{ product: String(faucetU2._id), quantity: 4 }] });
    const url = `/api/transfers/${body.data._id}/receive`;
    const [a, b] = await Promise.all([api(w.managerU1.token).post(url), api(w.managerU1.token).post(url)]);
    expect([a.status, b.status].sort()).toEqual([200, 400]);
    expect(await qty(faucetU1)).toBe(4);
  });

  test('cancelling an in-transit transfer returns the goods to the sender', async () => {
    await stockUp(w.u2, faucetU2, 10);
    const { body } = await create({ dispatch: true, lines: [{ product: String(faucetU2._id), quantity: 4 }] });
    await api(w.managerU2.token).post(`/api/transfers/${body.data._id}/cancel`).send({ note: 'Truck broke down' });
    expect(await qty(faucetU2)).toBe(10);
    expect(await qty(faucetU1)).toBe(0);
    expect((await api(w.managerU1.token).post(`/api/transfers/${body.data._id}/receive`)).status).toBe(400);
  });

  test('a unit cannot transfer to itself', async () => {
    const res = await api(w.managerU2.token).post('/api/transfers').send({ fromUnit: String(w.u2._id), toUnit: String(w.u2._id), lines: [{ product: String(faucetU2._id), quantity: 1 }] });
    expect(res.body.error.code).toBe('SAME_UNIT');
  });

  test('U1 cannot pull stock out of U2 by creating a transfer from U2', async () => {
    await stockUp(w.u2, faucetU2, 10);
    const res = await create({ dispatch: true, lines: [{ product: String(faucetU2._id), quantity: 5 }] }, w.managerU1.token);
    expect(res.status).toBe(403);
    expect(await qty(faucetU2)).toBe(10);
  });

  test('the unit directory lets a manager pick a destination without exposing its data', async () => {
    const own = await api(w.managerU2.token).get('/api/units');
    expect(own.body.data.map((u) => u.code)).toEqual(['U2']);

    const directory = await api(w.managerU2.token).get('/api/units?directory=true');
    expect(directory.body.data.map((u) => u.code)).toEqual(['U1', 'U2']);
    expect(Object.keys(directory.body.data[0]).sort()).toEqual(['_id', 'code', 'name', 'type']);

    expect((await api(w.managerU2.token).get(`/api/inventory?unit=${w.u1._id}`)).status).toBe(403);
  });

  test('both sides can see the transfer, pending filter works', async () => {
    await stockUp(w.u2, faucetU2, 10);
    await create({ dispatch: true, lines: [{ product: String(faucetU2._id), quantity: 1 }] });
    const fromU1 = await api(w.managerU1.token).get('/api/transfers?pending=true');
    const fromU2 = await api(w.managerU2.token).get('/api/transfers?pending=true');
    expect(fromU1.body.data).toHaveLength(1);
    expect(fromU2.body.data).toHaveLength(1);
  });
});
