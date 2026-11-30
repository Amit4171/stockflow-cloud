// Job work (Stage 9): orders, challans, partial receipts, wastage, returns,
// closing, costing, and the rule that material at a job worker can only be
// moved by its job work order.

const { useDatabase } = require('../helpers/db');
const { api, twoUnitWorld, product, stockUp } = require('../helpers/factory');
const { Inventory, StockMovement, Warehouse, Tenant, Brand, BusinessUnit } = require('../../backend/src/models');
const { channelAvailability } = require('../../backend/src/inventory/availabilityService');

useDatabase();

describe('job work', () => {
  let w;
  let worker;
  let steel;
  let paint;
  let bracket;

  const admin = () => api(w.admin.token);
  const mgr = () => api(w.managerU2.token);
  const op = () => api(w.operatorU2.token);
  const qtyAt = async (item, warehouse) => (await Inventory.findOne({ product: item._id, warehouse }).lean())?.quantity ?? 0;

  beforeEach(async () => {
    w = await twoUnitWorld();
    worker = (await admin().post('/api/suppliers').send({ code: 'SUP-0002', name: 'Sai Powder Coaters', jobWorker: true, address: 'Peenya 2nd Stage', taxId: '29AAACS1234K1Z5' }).expect(201)).body.data;
    steel = await product(w.u2, { name: 'MS Sheet 2mm', type: 'raw_material', codePrefix: 'R', uom: 'kg' }, w.admin);
    paint = await product(w.u2, { name: 'Powder Paint', type: 'raw_material', codePrefix: 'R', uom: 'kg' }, w.admin);
    bracket = await product(w.u2, { name: 'Coated Bracket', type: 'component', codePrefix: 'C' }, w.admin);
    await stockUp(w.u2, steel, 120, 50);
    await stockUp(w.u2, paint, 20, 200);
  });

  // 50 brackets: 2 kg steel and 0.2 kg paint each, Rs 12 a piece.
  const createOrder = (extra = {}) => op().post('/api/job-work').send({
    unit: String(w.u2._id),
    jobWorker: worker._id,
    process: 'Cutting and powder coating',
    product: String(bracket._id),
    quantity: 50,
    ratePerUnit: 12,
    materials: [{ product: String(steel._id), quantity: 100 }, { product: String(paint._id), quantity: 10 }],
    ...extra,
  });
  const issueAll = (order) => op().post(`/api/job-work/${order._id}/issue`).send({
    lines: [{ product: String(steel._id), quantity: 100 }, { product: String(paint._id), quantity: 10 }],
    vehicleNumber: 'KA01AB1234',
  });

  test('only a supplier marked as a job worker can get a job work order', async () => {
    const res = await createOrder({ jobWorker: String(w.supplier._id) }).expect(400);
    expect(res.body.error.code).toBe('NOT_A_JOB_WORKER');
    const list = await admin().get('/api/suppliers?jobWorker=true').expect(200);
    expect(list.body.data.map((s) => s.name)).toEqual(['Sai Powder Coaters']);
  });

  test('the full cycle: issue, two receipts with wastage, return, completed', async () => {
    const order = (await createOrder().expect(201)).body.data;
    expect(order).toMatchObject({ number: 'JW-U2-00001', status: 'open' });
    const workerWh = await Warehouse.findById(order.workerWarehouse).lean();
    expect(workerWh).toMatchObject({ kind: 'job_worker', code: 'JW-SUP-0002', isDefault: false });

    // Issue: stock moves to the job worker's warehouse; the unit still owns it.
    const issued = await issueAll(order).expect(201);
    expect(issued.body.challan).toBe('DC-U2-00001');
    expect(issued.body.data.status).toBe('at_worker');
    expect(await qtyAt(steel, workerWh._id)).toBe(100);
    const stock = await mgr().get(`/api/inventory?unit=${w.u2._id}`).expect(200);
    const steelRow = stock.body.data.find((r) => r.product.code === steel.code);
    expect(steelRow).toMatchObject({ quantity: 120, jobWorkQuantity: 100, available: 20 });

    // Receipt 1: 20 good + 2 rejected use the standard 2 kg / 0.2 kg a piece.
    const r1 = await op().post(`/api/job-work/${order._id}/receive`).send({ quantity: 20, rejectedQuantity: 2, workerChallan: 'SPC/118' }).expect(201);
    expect(r1.body.receipt).toBe('JR-U2-00001');
    expect(r1.body.data.status).toBe('partially_received');
    const receipt = r1.body.data.receipts[0];
    expect(receipt.consumed.map((c) => c.quantity)).toEqual([44, 4.4]);
    // (44 x 50 + 4.4 x 200 + 20 x 12) / 20 = 166
    expect(receipt).toMatchObject({ materialCost: 3080, charges: 240, unitCost: 166 });
    const bracketRow = await Inventory.findOne({ product: bracket._id }).lean();
    expect(bracketRow).toMatchObject({ quantity: 20, avgCost: 166 });

    // Receipt 2: the rest, with the actual steel used and some paint wasted.
    const r2 = await op().post(`/api/job-work/${order._id}/receive`).send({
      quantity: 28,
      consumption: [{ product: String(steel._id), quantity: 55 }, { product: String(paint._id), quantity: 5.2 }],
      scrap: [{ product: String(paint._id), quantity: 0.4 }],
    }).expect(201);
    expect(r2.body.data.status).toBe('received');

    // 1 kg of steel is still out, so the order can't simply be closed.
    const blocked = await mgr().post(`/api/job-work/${order._id}/close`).send({}).expect(409);
    expect(blocked.body.error.code).toBe('MATERIAL_AT_JOB_WORKER');
    expect(blocked.body.error.message).toContain(`1 ${steel.code}`);

    const back = await op().post(`/api/job-work/${order._id}/return`).send({ lines: [{ product: String(steel._id), quantity: 1 }] }).expect(201);
    expect(back.body.return).toBe('JRN-U2-00001');
    expect(back.body.data.status).toBe('completed');
    expect(await qtyAt(steel, workerWh._id)).toBe(0);
    expect(await qtyAt(paint, workerWh._id)).toBe(0);

    const detail = (await mgr().get(`/api/job-work/${order._id}`).expect(200)).body.data;
    const [s, p] = detail.summary.materials;
    expect(s).toMatchObject({ issuedQuantity: 100, consumedQuantity: 99, returnedQuantity: 1, atWorker: 0, standardForProcessed: 100, variance: -1 });
    expect(p).toMatchObject({ consumedQuantity: 9.6, scrapQuantity: 0.4, atWorker: 0, variance: 0 });
    expect(detail).toMatchObject({ receivedQuantity: 48, rejectedQuantity: 2, totalCharges: 576 });
    expect(detail.summary.pendingQuantity).toBe(0);

    const types = await StockMovement.distinct('type', { 'reference.id': order._id });
    expect(types.sort()).toEqual(['JOB_WORK_CONSUMPTION', 'JOB_WORK_ISSUE', 'JOB_WORK_OUTPUT', 'JOB_WORK_RETURN', 'JOB_WORK_SCRAP']);
    // Every issue and return line has a twin of opposite sign: the unit's
    // total never moved until material was actually used.
    const pairs = await StockMovement.find({ 'reference.id': order._id, type: { $in: ['JOB_WORK_ISSUE', 'JOB_WORK_RETURN'] } }).lean();
    expect(pairs.reduce((sum, m) => sum + m.quantity, 0)).toBeCloseTo(0, 6);
  });

  test('receipts can\'t exceed the order or use more than the job worker holds', async () => {
    const order = (await createOrder().expect(201)).body.data;
    const early = await op().post(`/api/job-work/${order._id}/receive`).send({ quantity: 1 }).expect(400);
    expect(early.body.error.code).toBe('INVALID_STATUS');
    await op().post(`/api/job-work/${order._id}/issue`).send({ lines: [{ product: String(steel._id), quantity: 20 }, { product: String(paint._id), quantity: 10 }] }).expect(201);

    const over = await op().post(`/api/job-work/${order._id}/receive`).send({ quantity: 51 }).expect(400);
    expect(over.body.error.code).toBe('OVER_RECEIPT');
    // 15 pieces need 30 kg steel; only 20 kg went out.
    const short = await op().post(`/api/job-work/${order._id}/receive`).send({ quantity: 15 }).expect(400);
    expect(short.body.error).toMatchObject({ code: 'SHORT_AT_WORKER' });
    expect(short.body.error.message).toContain(`${steel.code}: needs 30, 20 at the job worker`);
    // Nothing was written by the failed attempts.
    expect(await Inventory.countDocuments({ product: bracket._id, quantity: { $gt: 0 } })).toBe(0);
    const tooMuchBack = await op().post(`/api/job-work/${order._id}/return`).send({ lines: [{ product: String(steel._id), quantity: 21 }] }).expect(400);
    expect(tooMuchBack.body.error.code).toBe('EXCEEDS_AT_WORKER');
    const notInOrder = await op().post(`/api/job-work/${order._id}/issue`).send({ lines: [{ product: String(bracket._id), quantity: 1 }] }).expect(400);
    expect(notInOrder.body.error.code).toBe('NOT_IN_ORDER');
  });

  test('stock at a job worker can only be moved by its job work order', async () => {
    const order = (await createOrder().expect(201)).body.data;
    await issueAll(order).expect(201);
    const wh = String(order.workerWarehouse);

    const adjust = await mgr().post('/api/inventory/adjust').send({ unit: String(w.u2._id), warehouse: wh, product: String(steel._id), quantity: -5, reason: 'Count difference' }).expect(400);
    expect(adjust.body.error.code).toBe('JOB_WORKER_WAREHOUSE');
    const move = await mgr().post('/api/inventory/move').send({ unit: String(w.u2._id), product: String(steel._id), fromWarehouse: wh, toWarehouse: String((await Warehouse.findOne({ unit: w.u2._id, isDefault: true }))._id), quantity: 5 }).expect(400);
    expect(move.body.error.code).toBe('JOB_WORKER_WAREHOUSE');
    const sale = await mgr().post('/api/sales').send({ unit: String(w.u2._id), customer: String(w.customer._id), warehouse: wh, lines: [{ product: String(bracket._id), quantity: 1, unitPrice: 90 }] }).expect(400);
    expect(sale.body.error.code).toBe('JOB_WORKER_WAREHOUSE');
    const edit = await mgr().patch(`/api/warehouses/${wh}`).send({ name: 'Renamed' }).expect(400);
    expect(edit.body.error.code).toBe('JOB_WORKER_WAREHOUSE');

    // Hidden from pickers, shown when asked for.
    const plain = await mgr().get(`/api/warehouses?unit=${w.u2._id}`).expect(200);
    expect(plain.body.data.map((x) => x.kind)).not.toContain('job_worker');
    const all = await mgr().get(`/api/warehouses?unit=${w.u2._id}&includeJobWorkers=true`).expect(200);
    expect(all.body.data.find((x) => x.kind === 'job_worker')).toMatchObject({ jobWorker: { name: 'Sai Powder Coaters' }, stock: { quantity: 110 } });

    // Sales channels are never offered stock that is out at a job worker.
    const sellable = await channelAvailability({ unit: w.u2._id });
    expect(sellable.find((r) => r.name === steel.name)).toMatchObject({ physical: 20, sellable: 20 });
  });

  test('cancel before anything is sent; afterwards close, writing off with a reason', async () => {
    const first = (await createOrder().expect(201)).body.data;
    await op().post(`/api/job-work/${first._id}/cancel`).send({ note: 'Wrong job worker' }).expect(200);

    const order = (await createOrder().expect(201)).body.data;
    await issueAll(order).expect(201);
    expect((await op().post(`/api/job-work/${order._id}/cancel`).send({}).expect(400)).body.error.code).toBe('INVALID_STATUS');
    await op().post(`/api/job-work/${order._id}/receive`).send({ quantity: 10 }).expect(201);

    // While the order is open the supplier stays a job worker.
    const untick = await admin().patch(`/api/suppliers/${worker._id}`).send({ jobWorker: false }).expect(409);
    expect(untick.body.error.code).toBe('OPEN_JOB_WORK');

    // Operators can't close; managers must give a reason to write off.
    await op().post(`/api/job-work/${order._id}/close`).send({ writeOff: true, note: 'x' }).expect(403);
    expect((await mgr().post(`/api/job-work/${order._id}/close`).send({ writeOff: true }).expect(400)).body.error.code).toBe('NOTE_REQUIRED');
    const closed = await mgr().post(`/api/job-work/${order._id}/close`).send({ writeOff: true, note: 'Job worker shut down; material lost' }).expect(200);
    expect(closed.body.data).toMatchObject({ status: 'completed', shortClosed: true });
    expect(await qtyAt(steel, order.workerWarehouse)).toBe(0);
    const writeOff = await StockMovement.find({ 'reference.id': order._id, type: 'JOB_WORK_SCRAP' }).lean();
    expect(writeOff.map((m) => m.quantity).sort((a, b) => a - b)).toEqual([-80, -8]);
    expect(closed.body.data.returns[0]).toMatchObject({ writtenOff: true });
    // Every order is finished now, so the flag may be removed.
    await admin().patch(`/api/suppliers/${worker._id}`).send({ jobWorker: false }).expect(200);
  });

  test('materials can come from a BOM', async () => {
    const bom = (await mgr().post('/api/bom').send({ unit: String(w.u2._id), product: String(bracket._id), components: [{ product: String(steel._id), quantity: 2 }, { product: String(paint._id), quantity: 0.25 }] }).expect(201)).body.data;
    const order = (await op().post('/api/job-work').send({ unit: String(w.u2._id), jobWorker: worker._id, process: 'Coating', bom: bom._id, quantity: 8 }).expect(201)).body.data;
    expect(order.materials.map((m) => m.plannedQuantity)).toEqual([16, 2]);
    expect(String(order.product)).toBe(String(bracket._id));
  });

  test('the delivery challan carries sender, job worker, lines, value and the GST basis', async () => {
    const brand = await Brand.create({ code: 'NOVA', name: 'Nova Hardware', legalName: 'Nova Hardware Pvt Ltd', gstin: '29AABCN1234M1Z2' });
    await BusinessUnit.updateOne({ _id: w.u2._id }, { $set: { brand: brand._id, address: 'KIADB, Hoskote' } });
    const order = (await createOrder().expect(201)).body.data;
    await issueAll(order).expect(201);

    const challan = (await op().get(`/api/job-work/${order._id}/challans/DC-U2-00001`).expect(200)).body.data;
    expect(challan.from).toMatchObject({ name: 'Nova Hardware Pvt Ltd', brand: 'Nova Hardware', gstin: '29AABCN1234M1Z2', address: 'KIADB, Hoskote' });
    expect(challan.to).toMatchObject({ name: 'Sai Powder Coaters', gstin: '29AAACS1234K1Z5' });
    expect(challan.lines.map((l) => [l.code, l.quantity, l.value])).toEqual([[steel.code, 100, 5000], [paint.code, 10, 2000]]);
    expect(challan).toMatchObject({ totalValue: 7000, vehicleNumber: 'KA01AB1234', order: 'JW-U2-00001' });
    expect(challan.purpose).toMatch(/section 143/);
    await op().get(`/api/job-work/${order._id}/challans/DC-U2-00009`).expect(404);
  });

  test('job worker summary: value held, open orders and the GST one-year date', async () => {
    const order = (await createOrder({ expectedDate: '2020-01-01' }).expect(201)).body.data;
    await issueAll(order).expect(201);
    const rows = (await mgr().get('/api/job-work/workers').expect(200)).body.data;
    const row = rows.find((r) => r.name === 'Sai Powder Coaters');
    expect(row).toMatchObject({ openOrders: 1, overdueOrders: 1, itemsHeld: 2, valueHeld: 7000, gstOverdue: false });
    const issuedAt = (await mgr().get(`/api/job-work/${order._id}`)).body.data.firstIssuedAt;
    expect(new Date(row.gstDueBy) - new Date(issuedAt)).toBe(365 * 86400000);
    const listed = (await mgr().get('/api/job-work?open=true').expect(200)).body.data[0];
    expect(listed.summary).toMatchObject({ overdue: true, pendingQuantity: 50 });
  });

  test('unit access and plan module are enforced', async () => {
    const order = (await createOrder().expect(201)).body.data;
    await api(w.managerU1.token).get(`/api/job-work/${order._id}`).expect(403);
    expect((await api(w.managerU1.token).get('/api/job-work').expect(200)).body.data).toHaveLength(0);
    await api(w.viewer.token).post('/api/job-work').send({}).expect(403);

    await Tenant.updateOne({}, { $set: { 'subscription.plan': 'starter' } });
    const res = await mgr().get('/api/job-work').expect(402);
    expect(res.body.error.code).toBe('PLAN_REQUIRED');
    // Suppliers stay available through purchasing.
    await mgr().get('/api/suppliers').expect(200);
  });

  test('another company cannot see or touch the order', async () => {
    const order = (await createOrder().expect(201)).body.data;
    const other = await api().post('/api/auth/register').send({ name: 'Owner', email: 'owner@other.test', password: 'Password@123', companyName: 'Other Works' }).expect(201);
    await api(other.body.data.token).get(`/api/job-work/${order._id}`).expect(404);
    await api(other.body.data.token).post(`/api/job-work/${order._id}/issue`).send({ lines: [{ product: String(steel._id), quantity: 1 }] }).expect(404);
    expect((await api(other.body.data.token).get('/api/job-work').expect(200)).body.data).toHaveLength(0);
  });
});
