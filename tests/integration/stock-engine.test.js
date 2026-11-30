// Stage 3: holds, safety stock, sales reservations, channel orders, duplicate
// protection, concurrency (no overselling) and warehouse choice on documents.

const { useDatabase } = require('../helpers/db');
const { api, twoUnitWorld, product, stockUp } = require('../helpers/factory');
const { Inventory, StockMovement, Warehouse, SalesOrder, ChannelOrder, Tenant, ProductionOrder } = require('../../backend/src/models');
const inventory = require('../../backend/src/inventory/inventoryService');
const channelOrders = require('../../backend/src/inventory/channelOrderService');
const { channelAvailability } = require('../../backend/src/inventory/availabilityService');
const { runInTransaction } = require('../../backend/src/utils/transaction');

useDatabase();

const rowOf = (item, warehouse) => Inventory.findOne({ product: item._id, ...(warehouse && { warehouse: warehouse._id }) }).lean();
const setPolicy = (policy) => Tenant.updateMany({}, { $set: Object.fromEntries(Object.entries(policy).map(([k, v]) => [`settings.stockPolicy.${k}`, v])) });

describe('stock engine (Stage 3)', () => {
  let w;
  let faucet;
  let main;
  const admin = () => api(w.admin.token);

  beforeEach(async () => {
    w = await twoUnitWorld();
    faucet = await product(w.u1, { name: 'Premium Faucet', codePrefix: 'F', catalogKey: 'PREMIUM-FAUCET' }, w.admin);
    main = await Warehouse.findOne({ unit: w.u1._id, isDefault: true });
  });

  const channelOrder = (externalOrderId, quantity, extra = {}) => channelOrders.ingestOrder({
    channel: 'shopify', externalOrderId, unit: w.u1._id, lines: [{ sku: 'PREMIUM-FAUCET', quantity }], ...extra,
  }, w.admin.user);

  describe('the brief\'s example and the numbers', () => {
    test('100 on hand, orders 10 + 8 + 5 + 7 reserved: 70 is what channels see', async () => {
      await stockUp(w.u1, faucet, 100, 50);
      for (const [id, qty] of [['1001', 10], ['1002', 8], ['1003', 5], ['1004', 7]]) {
        const r = await channelOrder(id, qty);
        expect(r.order.status).toBe('reserved');
      }
      const row = await rowOf(faucet);
      expect(row).toMatchObject({ quantity: 100, reserved: 30, blocked: 0 });
      const [avail] = await channelAvailability({ sku: 'PREMIUM-FAUCET' });
      expect(avail).toMatchObject({ sku: 'PREMIUM-FAUCET', physical: 100, reserved: 30, sellable: 70, available: 70 });

      const res = await admin().get('/api/inventory/availability?sku=premium-faucet');
      expect(res.status).toBe(200);
      expect(res.body.data[0].available).toBe(70);
    });

    test('blocked and safety stock come off too, and the company buffer on top', async () => {
      await stockUp(w.u1, faucet, 100, 50);
      await channelOrder('A1', 30);
      expect((await admin().post('/api/inventory/hold').send({ unit: w.u1._id, product: faucet._id, quantity: 5, reason: 'QC check' })).status).toBe(201);
      expect((await admin().post('/api/inventory/safety').send({ unit: w.u1._id, product: faucet._id, safetyStock: 10 })).status).toBe(200);
      await setPolicy({ channelBuffer: 3 });

      const list = await admin().get(`/api/inventory?unit=${w.u1._id}`);
      const item = list.body.data.find((r) => r.product.code === faucet.code);
      expect(item).toMatchObject({ quantity: 100, reserved: 30, blocked: 5, safetyStock: 10, available: 65, sellable: 55 });
      const [avail] = await channelAvailability({ sku: 'PREMIUM-FAUCET' });
      expect(avail).toMatchObject({ sellable: 55, channelBuffer: 3, available: 52 });
    });

    test('inactive warehouses are not offered to channels', async () => {
      const gd2 = await Warehouse.create({ unit: w.u1._id, code: 'GD2', name: 'Godown' });
      await stockUp(w.u1, faucet, 10);
      await runInTransaction((session) => inventory.receiveStock({ unitId: w.u1._id, warehouseId: gd2._id, productId: faucet._id, quantity: 6, unitCost: 10, type: 'OPENING', session }));
      expect((await channelAvailability({ sku: 'PREMIUM-FAUCET' }))[0].available).toBe(16);
      await Warehouse.updateOne({ _id: gd2._id }, { active: false });
      expect((await channelAvailability({ sku: 'PREMIUM-FAUCET' }))[0].available).toBe(10);
    });
  });

  describe('holds', () => {
    test('blocked stock cannot be issued, reserved or held twice; it can be released or written off', async () => {
      await stockUp(w.u1, faucet, 10, 40);
      const hold = (path, quantity) => admin().post(`/api/inventory/${path}`).send({ unit: w.u1._id, product: faucet._id, quantity, reason: 'Damaged in rain' });
      expect((await hold('hold', 8)).status).toBe(201);
      expect((await hold('hold', 3)).body.error.code).toBe('INSUFFICIENT_STOCK');

      const issue = admin().post('/api/inventory/adjust').send({ unit: w.u1._id, product: faucet._id, quantity: -3, reason: 'Counted short' });
      expect((await issue).body.error.code).toBe('INSUFFICIENT_STOCK');
      await expect(channelOrder('X1', 3)).resolves.toMatchObject({ short: true });

      // Write off 5 of the damaged ones.
      const off = await admin().post('/api/inventory/adjust').send({ unit: w.u1._id, product: faucet._id, quantity: -5, reason: 'Scrapped damaged', fromBlocked: true });
      expect(off.status).toBe(201);
      expect(await rowOf(faucet)).toMatchObject({ quantity: 5, blocked: 3 });

      expect((await hold('release', 4)).body.error.code).toBe('INSUFFICIENT_BLOCKED');
      expect((await hold('release', 3)).status).toBe(201);
      expect(await rowOf(faucet)).toMatchObject({ quantity: 5, blocked: 0 });

      const lines = await StockMovement.find({ product: faucet._id }).sort({ _id: 1 }).lean();
      expect(lines.map((l) => [l.type, l.quantity, l.blockedChange ?? null])).toEqual([
        ['OPENING', 10, null], ['STOCK_BLOCK', 0, 8], ['ADJUSTMENT_OUT', -5, null], ['STOCK_UNBLOCK', 0, -3],
      ]);
    });

    test('only admins and managers may hold stock; viewers cannot', async () => {
      await stockUp(w.u1, faucet, 10);
      const res = await api(w.viewer.token).post('/api/inventory/hold').send({ unit: w.u1._id, product: faucet._id, quantity: 1, reason: 'Testing' });
      expect(res.status).toBe(403);
      const other = await api(w.managerU2.token).post('/api/inventory/hold').send({ unit: w.u1._id, product: faucet._id, quantity: 1, reason: 'Wrong unit' });
      expect(other.status).toBe(403);
    });
  });

  describe('sales reservation (D4)', () => {
    const order = (quantity, extra = {}) => admin().post('/api/sales').send({ unit: w.u1._id, customer: w.customer._id, lines: [{ product: faucet._id, quantity, unitPrice: 100 }], ...extra });

    test('existing companies keep the old rule: nothing is held until dispatch', async () => {
      await stockUp(w.u1, faucet, 10);
      const res = await order(4);
      expect(res.status).toBe(201);
      expect(res.body.data.lines[0].reservedQuantity).toBe(0);
      expect((await rowOf(faucet)).reserved).toBe(0);
    });

    test('reserve on confirmation: create holds, dispatch uses the hold, cancel gives it back', async () => {
      await setPolicy({ salesReservation: 'on_confirm' });
      await stockUp(w.u1, faucet, 10, 25);
      const a = await order(4);
      const b = await order(3);
      expect(a.status).toBe(201);
      expect(a.body.data.lines[0].reservedQuantity).toBe(4);
      expect(String(a.body.data.warehouse)).toBe(String(main._id));
      expect(await rowOf(faucet)).toMatchObject({ quantity: 10, reserved: 7 });

      // Only 3 left free - a third order for 4 is refused and nothing is saved.
      const c = await order(4);
      expect(c.status).toBe(409);
      expect(c.body.error.code).toBe('INSUFFICIENT_STOCK');
      expect(await SalesOrder.countDocuments()).toBe(2);

      expect((await admin().post(`/api/sales/${a.body.data._id}/dispatch`)).status).toBe(200);
      expect(await rowOf(faucet)).toMatchObject({ quantity: 6, reserved: 3 });
      expect((await admin().post(`/api/sales/${b.body.data._id}/cancel`)).status).toBe(200);
      expect(await rowOf(faucet)).toMatchObject({ quantity: 6, reserved: 0 });
      expect((await admin().post(`/api/sales/${b.body.data._id}/cancel`)).status).toBe(400);
    });

    test('sales orders may not dip into safety stock, production may', async () => {
      await setPolicy({ salesReservation: 'on_confirm' });
      await stockUp(w.u1, faucet, 10);
      await runInTransaction((session) => inventory.setSafetyStock({ unitId: w.u1._id, productId: faucet._id, safetyStock: 4, session }));
      expect((await order(7)).status).toBe(409);
      expect((await order(6)).status).toBe(201);
      // Production (the company's own use) can still reserve from safety stock.
      await expect(runInTransaction((session) => inventory.reserveStock({ unitId: w.u1._id, productId: faucet._id, quantity: 4, session }))).resolves.toBeTruthy();
    });

    test('switching the rule reserves open orders (flagging short ones) and switching back releases them', async () => {
      await stockUp(w.u1, faucet, 10);
      const a = await order(6);
      const b = await order(6);
      const res = await admin().patch('/api/settings/stock-policy').send({ salesReservation: 'on_confirm' });
      expect(res.status).toBe(200);
      expect(res.body.salesOrders).toMatchObject({ orders: 2, reserved: 1 });
      expect(res.body.salesOrders.short).toEqual([b.body.data.number]);
      expect(await rowOf(faucet)).toMatchObject({ reserved: 6 });
      expect(await SalesOrder.findById(b.body.data._id).lean()).toMatchObject({ stockShort: true });

      // The short order can't ship yet (only 4 free), the reserved one can.
      expect((await admin().post(`/api/sales/${b.body.data._id}/dispatch`)).status).toBe(409);
      const back = await admin().patch('/api/settings/stock-policy').send({ salesReservation: 'on_dispatch' });
      expect(back.body.salesOrders).toMatchObject({ released: 1 });
      expect(await rowOf(faucet)).toMatchObject({ reserved: 0 });
      expect((await admin().post(`/api/sales/${a.body.data._id}/dispatch`)).status).toBe(200);
    });

    test('only an admin can change stock rules', async () => {
      const res = await api(w.managerU1.token).patch('/api/settings/stock-policy').send({ channelBuffer: 2 });
      expect(res.status).toBe(403);
      expect((await api(w.managerU1.token).get('/api/settings/stock-policy')).body.data).toEqual({ salesReservation: 'on_dispatch', channelBuffer: 0, returnHandling: 'restock' });
    });

    test('a company that signs up now reserves at confirmation', async () => {
      const res = await api().post('/api/auth/register').send({ name: 'Owner', email: 'owner@newco.test', password: 'Password@123', companyName: 'New Co' });
      expect(res.status).toBe(201);
      const policy = await api(res.body.data.token).get('/api/settings/stock-policy');
      expect(policy.body.data.salesReservation).toBe('on_confirm');
    });
  });

  describe('channel orders', () => {
    test('dispatch takes the held stock out with a CHANNEL_DISPATCH line', async () => {
      await stockUp(w.u1, faucet, 10, 42);
      const { order } = await channelOrder('S-1', 4);
      const res = await admin().post(`/api/channel-orders/${order._id}/dispatch`).send({});
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('dispatched');
      expect(await rowOf(faucet)).toMatchObject({ quantity: 6, reserved: 0 });
      const line = await StockMovement.findOne({ type: 'CHANNEL_DISPATCH' }).lean();
      expect(line).toMatchObject({ quantity: -4, reference: { kind: 'ChannelOrder', number: 'SHOPIFY-S-1' } });
    });

    test('an order with no stock is kept as "short" (never lost) and ships once stock arrives', async () => {
      await stockUp(w.u1, faucet, 2);
      const r = await channelOrder('S-2', 5);
      expect(r).toMatchObject({ short: true, order: { status: 'short' } });
      expect((await rowOf(faucet)).reserved).toBe(0);
      expect((await admin().post(`/api/channel-orders/${r.order._id}/dispatch`).send({})).status).toBe(409);
      await stockUp(w.u1, faucet, 5);
      expect((await admin().post(`/api/channel-orders/${r.order._id}/dispatch`).send({})).status).toBe(200);
      expect(await rowOf(faucet)).toMatchObject({ quantity: 2 });
    });

    test('cancel releases the hold; a cancel after dispatch is refused', async () => {
      await stockUp(w.u1, faucet, 10);
      const { order } = await channelOrder('S-3', 4);
      const res = await admin().post(`/api/channel-orders/${order._id}/cancel`).send({ reason: 'Customer changed mind' });
      expect(res.body.data.status).toBe('cancelled');
      expect((await rowOf(faucet)).reserved).toBe(0);
      const again = await admin().post(`/api/channel-orders/${order._id}/cancel`).send({});
      expect(again.status).toBe(200);
      expect(again.body.duplicate).toBe(true);

      const { order: o2 } = await channelOrder('S-4', 2);
      await admin().post(`/api/channel-orders/${o2._id}/dispatch`).send({});
      const late = await admin().post(`/api/channel-orders/${o2._id}/cancel`).send({});
      expect(late.body.error.code).toBe('ALREADY_DISPATCHED');
    });

    test('returns come back at the dispatch cost; damaged ones go on hold; no over-returning', async () => {
      await stockUp(w.u1, faucet, 10, 30);
      const { order } = await channelOrder('S-5', 4);
      await channelOrders.dispatchOrder({ id: order._id }, {}, w.admin.user);
      await stockUp(w.u1, faucet, 10, 60); // cost moves to 45 average after dispatch

      const ret = (lines) => admin().post(`/api/channel-orders/${order._id}/return`).send({ lines });
      const first = await ret([{ sku: 'PREMIUM-FAUCET', quantity: 1 }, { sku: 'premium-faucet', quantity: 1, condition: 'damaged' }]);
      expect(first.status).toBe(200);
      expect(first.body.data.status).toBe('partially_returned');
      expect(await rowOf(faucet)).toMatchObject({ quantity: 18, blocked: 1 });
      const back = await StockMovement.find({ type: 'CHANNEL_RETURN' }).lean();
      expect(back.map((m) => m.unitCost)).toEqual([30, 30]);

      expect((await ret([{ sku: 'PREMIUM-FAUCET', quantity: 3 }])).body.error.code).toBe('RETURN_TOO_LARGE');
      const rest = await ret([{ sku: 'PREMIUM-FAUCET', quantity: 2 }]);
      expect(rest.body.data.status).toBe('returned');
    });

    test('company rule "check returns first" puts every return on hold', async () => {
      await setPolicy({ returnHandling: 'block' });
      await stockUp(w.u1, faucet, 5);
      const { order } = await channelOrder('S-6', 2);
      await channelOrders.dispatchOrder({ id: order._id }, {}, w.admin.user);
      await channelOrders.returnOrder({ id: order._id }, { lines: [{ sku: 'PREMIUM-FAUCET', quantity: 2 }] }, w.admin.user);
      expect(await rowOf(faucet)).toMatchObject({ quantity: 5, blocked: 2 });
    });

    test('unknown SKUs are refused with a clear error', async () => {
      const res = await admin().post('/api/channel-orders').send({ channel: 'amazon', externalOrderId: '403-1', unit: w.u1._id, lines: [{ sku: 'NOPE', quantity: 1 }] });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('UNKNOWN_SKU');
    });

    test('a unit manager sees only their own unit\'s channel orders', async () => {
      await stockUp(w.u1, faucet, 5);
      await channelOrder('S-7', 1);
      expect((await api(w.managerU1.token).get('/api/channel-orders')).body.data).toHaveLength(1);
      expect((await api(w.managerU2.token).get('/api/channel-orders')).body.data).toHaveLength(0);
      const res = await api(w.managerU2.token).post('/api/channel-orders').send({ channel: 'manual', externalOrderId: 'M-1', unit: w.u1._id, lines: [{ sku: 'PREMIUM-FAUCET', quantity: 1 }] });
      expect(res.status).toBe(403);
    });
  });

  describe('duplicates and concurrency', () => {
    test('the same webhook delivered five times at once reserves stock once', async () => {
      await stockUp(w.u1, faucet, 10);
      const results = await Promise.all(Array.from({ length: 5 }, () => channelOrder('DUP-1', 3)));
      expect(results.filter((r) => !r.duplicate)).toHaveLength(1);
      expect(await ChannelOrder.countDocuments({ externalOrderId: 'DUP-1' })).toBe(1);
      expect((await rowOf(faucet)).reserved).toBe(3);
    });

    test('a repeated event id is ignored', async () => {
      await stockUp(w.u1, faucet, 10);
      const { order } = await channelOrder('EV-1', 2);
      await channelOrders.dispatchOrder({ id: order._id }, {}, w.admin.user);
      const lines = [{ sku: 'PREMIUM-FAUCET', quantity: 1 }];
      const first = await channelOrders.returnOrder({ id: order._id }, { lines, eventId: 'ret-77' }, w.admin.user);
      const again = await channelOrders.returnOrder({ id: order._id }, { lines, eventId: 'ret-77' }, w.admin.user);
      expect([first.duplicate, again.duplicate]).toEqual([false, true]);
      expect((await rowOf(faucet)).quantity).toBe(9);
    });

    test('20 orders racing for 10 units: exactly 10 are reserved, never more', async () => {
      await stockUp(w.u1, faucet, 10);
      const results = await Promise.all(Array.from({ length: 20 }, (_, i) => channelOrder(`RACE-${i}`, 1)));
      expect(results.filter((r) => r.order.status === 'reserved')).toHaveLength(10);
      expect(results.filter((r) => r.order.status === 'short')).toHaveLength(10);
      const row = await rowOf(faucet);
      expect(row).toMatchObject({ quantity: 10, reserved: 10 });
    });

    test('parallel sales orders through the API cannot oversell either', async () => {
      await setPolicy({ salesReservation: 'on_confirm' });
      await stockUp(w.u1, faucet, 5);
      const res = await Promise.all(Array.from({ length: 8 }, () => admin().post('/api/sales').send({ unit: w.u1._id, customer: w.customer._id, lines: [{ product: faucet._id, quantity: 1, unitPrice: 10 }] })));
      expect(res.filter((r) => r.status === 201)).toHaveLength(5);
      expect(res.filter((r) => r.status === 409)).toHaveLength(3);
      expect(await rowOf(faucet)).toMatchObject({ quantity: 5, reserved: 5 });
    });

    test('dispatch and cancel racing on one order: only one wins', async () => {
      await stockUp(w.u1, faucet, 10);
      const { order } = await channelOrder('R-1', 4);
      const [d, c] = await Promise.allSettled([
        channelOrders.dispatchOrder({ id: order._id }, {}, w.admin.user),
        channelOrders.cancelOrder({ id: order._id }, {}, w.admin.user),
      ]);
      const row = await rowOf(faucet);
      expect(row.reserved).toBe(0);
      const final = await ChannelOrder.findById(order._id).lean();
      if (final.status === 'dispatched') expect(row.quantity).toBe(6);
      else expect(row.quantity).toBe(10);
      expect([d.status, c.status]).toContain('fulfilled');
    });
  });

  describe('Idempotency-Key header', () => {
    const adjust = (key, quantity = 5) => admin().post('/api/inventory/adjust').set('Idempotency-Key', key).send({ unit: w.u1._id, product: faucet._id, quantity, reason: 'Opening count' });

    test('a retried request is answered from memory and runs once', async () => {
      const first = await adjust('adj-0001-abc');
      const second = await adjust('adj-0001-abc');
      expect([first.status, second.status]).toEqual([201, 201]);
      expect(second.headers['idempotent-replayed']).toBe('true');
      expect(second.body).toEqual(first.body);
      expect(await StockMovement.countDocuments({ product: faucet._id })).toBe(1);
    });

    test('the same key with a different body is refused', async () => {
      await adjust('adj-0002-abc', 5);
      const res = await adjust('adj-0002-abc', 6);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    test('a failed request is not remembered, so it can be retried', async () => {
      const fail = await adjust('adj-0003-abc', -5);
      expect(fail.status).toBe(409);
      await stockUp(w.u1, faucet, 10);
      const retry = await adjust('adj-0003-abc', -5);
      expect(retry.status).toBe(201);
      expect(retry.headers['idempotent-replayed']).toBeUndefined();
    });

    test('a channel order posted twice with one key returns the same order', async () => {
      await stockUp(w.u1, faucet, 10);
      const body = { channel: 'api', externalOrderId: 'API-9', unit: w.u1._id, lines: [{ sku: 'PREMIUM-FAUCET', quantity: 2 }] };
      const a = await admin().post('/api/channel-orders').set('Idempotency-Key', 'order-api-9').send(body);
      const b = await admin().post('/api/channel-orders').set('Idempotency-Key', 'order-api-9').send(body);
      expect(a.status).toBe(201);
      expect(b.body.data._id).toBe(a.body.data._id);
      // Even without the header, the order id itself protects against doubles.
      const c = await admin().post('/api/channel-orders').send(body);
      expect(c.status).toBe(200);
      expect(c.body.duplicate).toBe(true);
      expect((await rowOf(faucet)).reserved).toBe(2);
    });
  });

  describe('warehouse choice on documents', () => {
    let gd2;
    beforeEach(async () => {
      gd2 = await Warehouse.create({ unit: w.u1._id, code: 'GD2', name: 'Back godown' });
    });

    test('a goods receipt can go straight into a chosen warehouse', async () => {
      const res = await admin().post('/api/receipts').send({ unit: w.u1._id, supplier: w.supplier._id, warehouse: gd2._id, lines: [{ product: faucet._id, quantity: 7, unitCost: 20 }] });
      expect(res.status).toBe(201);
      expect(String(res.body.data.warehouse)).toBe(String(gd2._id));
      expect((await rowOf(faucet, gd2)).quantity).toBe(7);
    });

    test('a sales order from a chosen warehouse ships from there', async () => {
      await runInTransaction((session) => inventory.receiveStock({ unitId: w.u1._id, warehouseId: gd2._id, productId: faucet._id, quantity: 5, unitCost: 10, type: 'OPENING', session }));
      const so = await admin().post('/api/sales').send({ unit: w.u1._id, customer: w.customer._id, warehouse: gd2._id, lines: [{ product: faucet._id, quantity: 2, unitPrice: 10 }] });
      expect((await admin().post(`/api/sales/${so.body.data._id}/dispatch`)).status).toBe(200);
      expect((await rowOf(faucet, gd2)).quantity).toBe(3);
    });

    test('a warehouse from another unit is refused', async () => {
      const otherMain = await inventory.defaultWarehouse(w.u2._id);
      const res = await admin().post('/api/receipts').send({ unit: w.u1._id, supplier: w.supplier._id, warehouse: otherMain._id, lines: [{ product: faucet._id, quantity: 1, unitCost: 1 }] });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('WAREHOUSE_MISMATCH');
    });

    test('production reserves in and delivers to its chosen warehouse', async () => {
      const brass = await product(w.u2, { name: 'Brass', type: 'raw_material', codePrefix: 'R' }, w.admin);
      const pump = await product(w.u2, { name: 'Pump', codePrefix: 'P' }, w.admin);
      const plant = await Warehouse.create({ unit: w.u2._id, code: 'FLOOR', name: 'Shop floor', kind: 'production' });
      await runInTransaction((session) => inventory.receiveStock({ unitId: w.u2._id, warehouseId: plant._id, productId: brass._id, quantity: 10, unitCost: 5, type: 'OPENING', session }));
      const bom = await admin().post('/api/bom').send({ unit: w.u2._id, product: pump._id, components: [{ product: brass._id, quantity: 2 }] });
      const mo = await admin().post('/api/production').send({ unit: w.u2._id, bom: bom.body.data._id, quantity: 3, warehouse: plant._id });
      expect(mo.status).toBe(201);
      expect((await admin().post(`/api/production/${mo.body.data._id}/start`)).status).toBe(200);
      expect((await rowOf(brass, plant)).reserved).toBe(6);
      expect((await admin().post(`/api/production/${mo.body.data._id}/complete`).send({})).status).toBe(200);
      expect((await rowOf(pump, plant)).quantity).toBe(3);
      expect(String((await ProductionOrder.findById(mo.body.data._id).lean()).warehouse)).toBe(String(plant._id));
    });

    test('a transfer can name the warehouses on both sides', async () => {
      const u2Store = await Warehouse.create({ unit: w.u2._id, code: 'STORE2', name: 'Plant store' });
      await product(w.u2, { name: 'Premium Faucet', codePrefix: 'F', catalogKey: 'PREMIUM-FAUCET' }, w.admin);
      await runInTransaction((session) => inventory.receiveStock({ unitId: w.u1._id, warehouseId: gd2._id, productId: faucet._id, quantity: 5, unitCost: 10, type: 'OPENING', session }));
      const tr = await admin().post('/api/transfers').send({ fromUnit: w.u1._id, toUnit: w.u2._id, fromWarehouse: gd2._id, toWarehouse: u2Store._id, dispatch: true, lines: [{ product: faucet._id, quantity: 2 }] });
      expect(tr.body.error).toBeUndefined();
      expect(tr.status).toBe(201);
      expect((await rowOf(faucet, gd2)).quantity).toBe(3);
      // In transit shows on the receiving item before it arrives.
      const list = await admin().get(`/api/inventory?unit=${w.u2._id}`);
      expect(list.body.data.find((r) => r.product.catalogKey === 'PREMIUM-FAUCET')?.inTransit).toBe(2);
      expect((await admin().post(`/api/transfers/${tr.body.data._id}/receive`).send({})).status).toBe(200);
      const dest = await Inventory.findOne({ warehouse: u2Store._id }).lean();
      expect(dest.quantity).toBe(2);
    });
  });
});
