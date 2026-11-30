// BOMs (versions, cycles) and production orders (reserve, consume, cost).

const { useDatabase } = require('../helpers/db');
const { api, twoUnitWorld, product, stockUp } = require('../helpers/factory');
const { Inventory, ProductionOrder } = require('../../backend/src/models');

useDatabase();

describe('bills of materials and production', () => {
  let w;
  let brass;
  let cartridge;
  let faucet;

  beforeEach(async () => {
    w = await twoUnitWorld();
    brass = await product(w.u2, { name: 'Brass Rod', type: 'raw_material', codePrefix: 'R', uom: 'kg' }, w.admin);
    cartridge = await product(w.u2, { name: 'Ceramic Cartridge', type: 'raw_material', codePrefix: 'R' }, w.admin);
    faucet = await product(w.u2, { name: 'Premium Faucet', codePrefix: 'F' }, w.admin);
  });

  const mgr = () => api(w.managerU2.token);
  const row = (item) => Inventory.findOne({ product: item._id }).lean();

  const createBom = (components, item = faucet) =>
    mgr().post('/api/bom').send({ unit: String(w.u2._id), product: String(item._id), components });

  const faucetBom = () => createBom([
    { product: String(brass._id), quantity: 2 },
    { product: String(cartridge._id), quantity: 1 },
  ]);

  const createOrder = async (quantity) => {
    const bom = (await faucetBom()).body.data;
    return (await mgr().post('/api/production').send({ unit: String(w.u2._id), bom: bom._id, quantity })).body.data;
  };

  describe('BOM rules', () => {
    test('new version supersedes the previous one', async () => {
      const v1 = (await faucetBom()).body.data;
      const v2 = (await faucetBom()).body.data;
      expect([v1.version, v2.version]).toEqual([1, 2]);
      const list = await mgr().get('/api/bom?active=true');
      expect(list.body.data.map((b) => b.version)).toEqual([2]);
    });

    test('components must come from the same unit', async () => {
      const u1Brass = await product(w.u1, { name: 'Brass Rod', type: 'raw_material', codePrefix: 'R' }, w.admin);
      const res = await mgr().post('/api/bom').send({ unit: String(w.u2._id), product: String(faucet._id), components: [{ product: String(u1Brass._id), quantity: 1 }] });
      expect(res.status).toBe(400);
    });

    test('an item cannot be made from itself, directly or indirectly', async () => {
      const body = await product(w.u2, { name: 'Faucet Body', type: 'component', codePrefix: 'C' }, w.admin);
      const subAssembly = await product(w.u2, { name: 'Valve Assembly', type: 'component', codePrefix: 'C' }, w.admin);

      expect((await createBom([{ product: String(body._id), quantity: 1 }], body)).body.error.code).toBe('BOM_CYCLE');

      expect((await createBom([{ product: String(subAssembly._id), quantity: 1 }], body)).status).toBe(201);
      const cycle = await createBom([{ product: String(body._id), quantity: 1 }], subAssembly);
      expect(cycle.body.error.code).toBe('BOM_CYCLE');
    });

    test('raw materials cannot have a BOM', async () => {
      const res = await createBom([{ product: String(cartridge._id), quantity: 1 }], brass);
      expect(res.body.error.code).toBe('INVALID_PRODUCT_TYPE');
    });
  });

  test('order calculates materials from the BOM', async () => {
    const order = await createOrder(10);
    expect(order.number).toBe('MO-U2-00001');
    expect(order.materials.map((m) => m.requiredQuantity)).toEqual([20, 10]);
  });

  test('starting reserves materials; reserved stock cannot be sold elsewhere', async () => {
    await stockUp(w.u2, brass, 25, 500);
    await stockUp(w.u2, cartridge, 10, 140);
    const order = await createOrder(10);

    const started = await mgr().post(`/api/production/${order._id}/start`);
    expect(started.body.data.status).toBe('in_progress');
    expect(await row(brass)).toMatchObject({ quantity: 25, reserved: 20 });

    // only 5 kg is actually free now
    const adjust = await api(w.admin.token).post('/api/inventory/adjust').send({ unit: String(w.u2._id), product: String(brass._id), quantity: -6, reason: 'Scrap' });
    expect(adjust.status).toBe(409);
  });

  test('if one material is short, no reservation is left behind', async () => {
    await stockUp(w.u2, brass, 100);
    await stockUp(w.u2, cartridge, 3);
    const order = await createOrder(10);

    const res = await mgr().post(`/api/production/${order._id}/start`);
    expect(res.status).toBe(409);
    expect((await row(brass)).reserved).toBe(0);
    expect((await ProductionOrder.findById(order._id)).status).toBe('planned');
  });

  test('completion consumes materials and books finished goods at material cost', async () => {
    await stockUp(w.u2, brass, 100, 540);
    await stockUp(w.u2, cartridge, 50, 140);
    const order = await createOrder(10);
    await mgr().post(`/api/production/${order._id}/start`);

    const res = await mgr().post(`/api/production/${order._id}/complete`).send({});
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'completed', producedQuantity: 10, materialCost: 12200, unitCost: 1220 });

    expect(await row(brass)).toMatchObject({ quantity: 80, reserved: 0 });
    expect(await row(cartridge)).toMatchObject({ quantity: 40, reserved: 0 });
    expect(await row(faucet)).toMatchObject({ quantity: 10, avgCost: 1220 });
  });

  test('partial output consumes proportionally and releases the rest', async () => {
    await stockUp(w.u2, brass, 100);
    await stockUp(w.u2, cartridge, 50);
    const order = await createOrder(10);
    await mgr().post(`/api/production/${order._id}/start`);
    await mgr().post(`/api/production/${order._id}/complete`).send({ producedQuantity: 6 });

    expect(await row(brass)).toMatchObject({ quantity: 88, reserved: 0 });
    expect((await row(faucet)).quantity).toBe(6);
  });

  test('actual consumption can be recorded (e.g. scrap) but not beyond stock', async () => {
    await stockUp(w.u2, brass, 22);
    await stockUp(w.u2, cartridge, 10);
    const order = await createOrder(10);
    await mgr().post(`/api/production/${order._id}/start`);

    const tooMuch = await mgr().post(`/api/production/${order._id}/complete`).send({ consumption: [{ product: String(brass._id), quantity: 23 }] });
    expect(tooMuch.status).toBe(409);
    expect(await row(brass)).toMatchObject({ quantity: 22, reserved: 20 }); // untouched

    const ok = await mgr().post(`/api/production/${order._id}/complete`).send({ consumption: [{ product: String(brass._id), quantity: 21.5 }] });
    expect(ok.status).toBe(200);
    expect(await row(brass)).toMatchObject({ quantity: 0.5, reserved: 0 });
  });

  test('cannot over-produce or consume items outside the BOM', async () => {
    await stockUp(w.u2, brass, 100);
    await stockUp(w.u2, cartridge, 50);
    const order = await createOrder(10);
    expect((await mgr().post(`/api/production/${order._id}/complete`).send({ producedQuantity: 11 })).body.error.code).toBe('OVER_PRODUCTION');
    expect((await mgr().post(`/api/production/${order._id}/complete`).send({ consumption: [{ product: String(faucet._id), quantity: 1 }] })).body.error.code).toBe('NOT_IN_BOM');
  });

  test('cancelling an in-progress order releases reservations', async () => {
    await stockUp(w.u2, brass, 30);
    await stockUp(w.u2, cartridge, 30);
    const order = await createOrder(10);
    await mgr().post(`/api/production/${order._id}/start`);
    await mgr().post(`/api/production/${order._id}/cancel`);
    expect(await row(brass)).toMatchObject({ quantity: 30, reserved: 0 });
    expect((await mgr().post(`/api/production/${order._id}/complete`)).status).toBe(400);
  });

  test('a completed order cannot be completed twice', async () => {
    await stockUp(w.u2, brass, 100);
    await stockUp(w.u2, cartridge, 50);
    const order = await createOrder(5);
    const [a, b] = await Promise.all([
      mgr().post(`/api/production/${order._id}/complete`).send({}),
      mgr().post(`/api/production/${order._id}/complete`).send({}),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 400]);
    expect((await row(faucet)).quantity).toBe(5);
    expect((await row(brass)).quantity).toBe(90);
  });
});
