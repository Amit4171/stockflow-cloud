// Job work (Stage 9): send material to an outside job worker, get processed
// goods back, and keep an exact account of what is still out there.
//
//   create   plan the order: job worker, process, finished item, quantity,
//            materials (typed in or taken from a BOM), rate per piece
//   issue    material leaves our warehouse for the job worker's warehouse
//            (JOB_WORK_ISSUE, at average cost) under a delivery challan
//   receive  goods come back, in as many lots as needed. Material used for
//            them (standard use unless the actual figure is typed in) and any
//            wastage leave the job worker's warehouse (JOB_WORK_CONSUMPTION /
//            JOB_WORK_SCRAP); the goods come into ours (JOB_WORK_OUTPUT) at
//            (material + wastage + job charges) / good pieces
//   return   unused material comes back (JOB_WORK_RETURN)
//   close    finish early, or write off material the job worker can't return
//   cancel   only while nothing has been sent
//
// Each step is one transaction: the stock lines, the document and the audit
// line are written together or not at all.

const {
  JobWorkOrder, Supplier, Product, BusinessUnit, BillOfMaterials, Warehouse, Inventory, Tenant, Brand,
} = require('../models');
const AppError = require('../utils/AppError');
const clock = require('../utils/clock');
const { paginate } = require('../utils/pagination');
const { escapeRegex } = require('../utils/text');
const { runInTransaction } = require('../utils/transaction');
const { roundMoney, roundQty, roundTo, EPSILON } = require('../utils/numbers');
const { assertUnitAccess, unitScope } = require('./accessService');
const { nextDocumentNumber } = require('./numberingService');
const { requiredMaterials } = require('./bomService');
const inventory = require('../inventory/inventoryService');
const audit = require('./auditService');
const { currentTenant } = require('../security/tenantContext');

// GST: inputs sent for job work must come back (or be supplied from the job
// worker's place) within one year of the challan (CGST Act s.143).
const GST_RETURN_DAYS = 365;
const DAY = 86400000;

const POPULATE = [
  { path: 'unit', select: 'code name' },
  { path: 'jobWorker', select: 'code name phone' },
  { path: 'warehouse', select: 'code name' },
  { path: 'workerWarehouse', select: 'code name' },
  { path: 'product', select: 'code name uom' },
  { path: 'materials.product', select: 'code name uom' },
];

const OPEN_STATES = ['at_worker', 'partially_received', 'received'];

const ref = (order, number) => ({ kind: 'JobWorkOrder', id: order._id, number: number || order.number });
const atWorker = (m) => roundQty(m.issuedQuantity - m.returnedQuantity - m.consumedQuantity - m.scrapQuantity);
const anythingAtWorker = (order) => order.materials.some((m) => atWorker(m) > EPSILON);

// ------------------------------------------------------------------ helpers

// The job worker's warehouse in this unit, created on first use. Its code is
// JW- plus the supplier code where that fits the warehouse code rules.
async function workerWarehouse(unit, supplier, session) {
  const existing = await Warehouse.findOne({ unit: unit._id, jobWorker: supplier._id }).session(session);
  if (existing) {
    if (!existing.active) { existing.active = true; await existing.save({ session }); }
    return existing;
  }
  let code = `JW-${supplier.code.replace(/[^A-Z0-9-]/g, '')}`.slice(0, 12);
  if (await Warehouse.exists({ unit: unit._id, code }).session(session)) code = `JW-${String(supplier._id).slice(-9).toUpperCase()}`;
  const [created] = await Warehouse.create([{
    unit: unit._id,
    code,
    name: `${supplier.name} (job worker)`.slice(0, 120),
    kind: 'job_worker',
    jobWorker: supplier._id,
    address: supplier.address,
    isDefault: false,
    active: true,
  }], { session });
  return created;
}

async function loadOrder(id, user, session) {
  const order = await JobWorkOrder.findById(id).session(session);
  if (!order) throw AppError.notFound('Job work order');
  assertUnitAccess(user, order.unit);
  return order;
}

function assertState(order, allowed, action) {
  if (!allowed.includes(order.status)) {
    throw AppError.badRequest(`${order.number} is ${order.status.replaceAll('_', ' ')} and cannot be ${action}`, 'INVALID_STATUS');
  }
}

function materialOf(order, productId) {
  const material = order.materials.find((m) => String(m.product) === String(productId));
  if (!material) throw AppError.badRequest('That item is not one of this order\'s materials', 'NOT_IN_ORDER');
  return material;
}

// Merges repeated items in a line list and drops zero lines.
function mergeLines(lines = []) {
  const merged = new Map();
  for (const l of lines) {
    const q = roundQty(l.quantity);
    if (q < 0) throw AppError.badRequest('Quantities cannot be negative', 'INVALID_QUANTITY');
    merged.set(String(l.product), roundQty((merged.get(String(l.product)) || 0) + q));
  }
  return [...merged.entries()].filter(([, q]) => q > EPSILON).map(([product, quantity]) => ({ product, quantity }));
}

// Product codes for messages, in one query.
async function codesOf(ids, session) {
  const products = await Product.find({ _id: { $in: ids } }).select('code').session(session).lean();
  return new Map(products.map((p) => [String(p._id), p.code]));
}

// Status from the order's own figures. Rejected pieces count as dealt with:
// they won't be made again on this order. Once every piece is dealt with and
// nothing is left at the job worker, the order is done.
function settleStatus(order) {
  const processed = order.receivedQuantity + order.rejectedQuantity;
  if (processed + EPSILON >= order.quantity) {
    if (anythingAtWorker(order)) order.status = 'received';
    else { order.status = 'completed'; order.completedAt = order.completedAt || clock.now(); }
  } else if (processed > EPSILON) order.status = 'partially_received';
  else order.status = order.issues.length ? 'at_worker' : 'open';
}

// ------------------------------------------------------------------- create

async function createOrder(data, user) {
  assertUnitAccess(user, data.unit);

  return runInTransaction(async (session) => {
    const unit = await BusinessUnit.findById(data.unit).session(session);
    if (!unit || !unit.active) throw AppError.badRequest('Business unit not found or inactive');

    const worker = await Supplier.findById(data.jobWorker).session(session);
    if (!worker || !worker.active) throw AppError.badRequest('Job worker not found or inactive', 'JOB_WORKER_NOT_FOUND');
    if (!worker.jobWorker) throw AppError.badRequest(`${worker.name} is not marked as a job worker. Tick "Job worker" on the supplier first.`, 'NOT_A_JOB_WORKER');

    const quantity = roundQty(data.quantity);
    let productId = data.product;
    let planned;
    if (data.bom) {
      const bom = await BillOfMaterials.findById(data.bom).session(session);
      if (!bom || !bom.unit.equals(unit._id)) throw AppError.badRequest('Bill of materials not found in this unit', 'BOM_NOT_FOUND');
      if (!bom.active) throw AppError.badRequest(`BOM v${bom.version} is no longer active`, 'BOM_INACTIVE');
      if (productId && String(productId) !== String(bom.product)) throw AppError.badRequest('The BOM is for a different item', 'BOM_MISMATCH');
      productId = bom.product;
      planned = requiredMaterials(bom, quantity).map((m) => ({ product: m.product, quantity: m.requiredQuantity }));
    } else {
      planned = mergeLines(data.materials);
    }
    if (!productId) throw AppError.badRequest('Pick the item the job worker will send back', 'VALIDATION_ERROR');
    if (!planned.length) throw AppError.badRequest('Add at least one material to send', 'NO_MATERIALS');

    const ids = [String(productId), ...planned.map((m) => String(m.product))];
    if (planned.some((m) => String(m.product) === String(productId))) {
      throw AppError.badRequest('The finished item cannot also be one of its materials', 'SAME_ITEM');
    }
    const products = await Product.find({ _id: { $in: ids }, unit: unit._id }).select('active code').session(session).lean();
    const found = new Map(products.map((p) => [String(p._id), p]));
    for (const id of ids) {
      if (!found.has(id)) throw AppError.badRequest('Every item must belong to this business unit', 'UNIT_MISMATCH');
      if (!found.get(id).active) throw AppError.badRequest(`${found.get(id).code} is inactive`, 'PRODUCT_INACTIVE');
    }

    // Our warehouse: goods come back into it, so it must be able to receive.
    const warehouse = await inventory.resolveWarehouse(unit._id, data.warehouse, session, { forIncoming: true });
    const workerWh = await workerWarehouse(unit, worker, session);

    const [order] = await JobWorkOrder.create([{
      number: await nextDocumentNumber('JW', unit.code, session),
      unit: unit._id,
      jobWorker: worker._id,
      warehouse: warehouse._id,
      workerWarehouse: workerWh._id,
      process: data.process,
      product: productId,
      quantity,
      ratePerUnit: roundMoney(data.ratePerUnit || 0),
      materials: planned.map((m) => ({ product: m.product, plannedQuantity: roundQty(m.quantity) })),
      expectedDate: data.expectedDate,
      notes: data.notes,
      createdBy: user._id,
    }], { session });

    await audit.record({
      user, action: 'jobwork.create', entity: 'JobWorkOrder', entityId: order._id, unit: unit._id,
      summary: `${order.number}: ${quantity} x ${found.get(String(productId)).code} (${data.process}) with ${worker.name}`, session,
    });
    return order;
  });
}

// -------------------------------------------------------------------- issue

async function issueMaterials(id, data, user) {
  return runInTransaction(async (session) => {
    const order = await loadOrder(id, user, session);
    assertState(order, ['open', 'at_worker', 'partially_received'], 'sent more material');
    const lines = mergeLines(data.lines);
    if (!lines.length) throw AppError.badRequest('Enter a quantity for at least one material', 'NO_LINES');
    for (const l of lines) materialOf(order, l.product);

    const unit = await BusinessUnit.findById(order.unit).select('code').session(session).lean();
    const number = await nextDocumentNumber('DC', unit.code, session);
    const issued = [];
    for (const l of lines) {
      const out = await inventory.issueStock({
        unitId: order.unit, warehouseId: order.warehouse, productId: l.product, quantity: l.quantity,
        type: 'JOB_WORK_ISSUE', reference: ref(order, number), note: data.note, user, session,
      });
      await inventory.receiveStock({
        unitId: order.unit, warehouseId: order.workerWarehouse, productId: l.product, quantity: l.quantity,
        unitCost: out.avgCost, type: 'JOB_WORK_ISSUE', reference: ref(order, number), note: data.note, user, session,
      });
      const material = materialOf(order, l.product);
      material.issuedQuantity = roundQty(material.issuedQuantity + l.quantity);
      issued.push({ product: l.product, quantity: l.quantity, unitCost: roundTo(out.avgCost, 4) });
    }

    order.issues.push({ number, at: clock.now(), by: user._id, lines: issued, vehicleNumber: data.vehicleNumber, note: data.note });
    order.firstIssuedAt = order.firstIssuedAt || clock.now();
    settleStatus(order);
    await order.save({ session });

    const value = roundMoney(issued.reduce((s, l) => s + l.quantity * l.unitCost, 0));
    await audit.record({
      user, action: 'jobwork.issue', entity: 'JobWorkOrder', entityId: order._id, unit: order.unit,
      summary: `${order.number}: challan ${number}, ${issued.length} material(s) sent, value ${value}`, metadata: { challan: number, value }, session,
    });
    return { order, challan: number };
  });
}

// ------------------------------------------------------------------ receive

async function receiveGoods(id, data, user) {
  return runInTransaction(async (session) => {
    const order = await loadOrder(id, user, session);
    assertState(order, ['at_worker', 'partially_received'], 'received');

    const good = roundQty(data.quantity || 0);
    const rejected = roundQty(data.rejectedQuantity || 0);
    const processed = roundQty(good + rejected);
    if (processed <= EPSILON) throw AppError.badRequest('Enter the pieces received (good or rejected)', 'INVALID_QUANTITY');
    if (order.receivedQuantity + order.rejectedQuantity + processed > order.quantity + EPSILON) {
      const left = roundQty(order.quantity - order.receivedQuantity - order.rejectedQuantity);
      throw AppError.badRequest(`Only ${left} piece(s) are still due on ${order.number}`, 'OVER_RECEIPT');
    }

    // What was used: the figure typed in, otherwise the standard for the
    // pieces processed (good and rejected both used material).
    const overrides = new Map(mergeLines(data.consumption).map((l) => [l.product, l.quantity]));
    for (const c of data.consumption || []) if (roundQty(c.quantity) === 0) overrides.set(String(c.product), 0);
    for (const productId of overrides.keys()) materialOf(order, productId);
    const scrapLines = mergeLines(data.scrap);
    for (const s of scrapLines) materialOf(order, s.product);
    const scrapBy = new Map(scrapLines.map((s) => [s.product, s.quantity]));

    const plan = order.materials.map((m) => {
      const standard = roundQty((m.plannedQuantity / order.quantity) * processed);
      return { material: m, use: overrides.has(String(m.product)) ? overrides.get(String(m.product)) : standard, scrap: scrapBy.get(String(m.product)) || 0 };
    });

    // Check against the order's own account first, for a message that says
    // what to do rather than a bare "not enough stock".
    const short = plan.filter((p) => p.use + p.scrap > atWorker(p.material) + EPSILON);
    if (short.length) {
      const codes = await codesOf(short.map((p) => p.material.product), session);
      const detail = short.map((p) => `${codes.get(String(p.material.product))}: needs ${roundQty(p.use + p.scrap)}, ${atWorker(p.material)} at the job worker`).join('; ');
      throw AppError.badRequest(`Not enough material at the job worker (${detail}). Send more, or enter the quantity actually used.`, 'SHORT_AT_WORKER');
    }

    const unit = await BusinessUnit.findById(order.unit).select('code').session(session).lean();
    const number = await nextDocumentNumber('JR', unit.code, session);
    const consumed = [];
    const scrapped = [];
    let materialCost = 0;
    let scrapCost = 0;
    for (const p of plan) {
      const common = { unitId: order.unit, warehouseId: order.workerWarehouse, productId: p.material.product, reference: ref(order, number), note: data.note, user, session };
      if (p.use > EPSILON) {
        const row = await inventory.issueStock({ ...common, quantity: p.use, type: 'JOB_WORK_CONSUMPTION' });
        p.material.consumedQuantity = roundQty(p.material.consumedQuantity + p.use);
        consumed.push({ product: p.material.product, quantity: p.use, unitCost: roundTo(row.avgCost, 4) });
        materialCost += p.use * row.avgCost;
      }
      if (p.scrap > EPSILON) {
        const row = await inventory.issueStock({ ...common, quantity: p.scrap, type: 'JOB_WORK_SCRAP' });
        p.material.scrapQuantity = roundQty(p.material.scrapQuantity + p.scrap);
        scrapped.push({ product: p.material.product, quantity: p.scrap, unitCost: roundTo(row.avgCost, 4) });
        scrapCost += p.scrap * row.avgCost;
      }
    }

    // Normal wastage and the job charges are part of what the good pieces
    // cost. If every piece was rejected there is nothing to carry the cost.
    const charges = roundMoney(order.ratePerUnit * good);
    const unitCost = good > EPSILON ? roundTo((materialCost + scrapCost + charges) / good, 4) : 0;
    if (good > EPSILON) {
      await inventory.receiveStock({
        unitId: order.unit, warehouseId: order.warehouse, productId: order.product, quantity: good, unitCost,
        type: 'JOB_WORK_OUTPUT', reference: ref(order, number), note: data.note, user, session,
      });
    }

    order.receipts.push({
      number, at: clock.now(), by: user._id, quantity: good, rejectedQuantity: rejected, consumed, scrap: scrapped,
      materialCost: roundMoney(materialCost), scrapCost: roundMoney(scrapCost), charges, unitCost,
      workerChallan: data.workerChallan, note: data.note,
    });
    order.receivedQuantity = roundQty(order.receivedQuantity + good);
    order.rejectedQuantity = roundQty(order.rejectedQuantity + rejected);
    order.totalMaterialCost = roundMoney(order.totalMaterialCost + materialCost + scrapCost);
    order.totalCharges = roundMoney(order.totalCharges + charges);
    settleStatus(order);
    await order.save({ session });

    await audit.record({
      user, action: 'jobwork.receive', entity: 'JobWorkOrder', entityId: order._id, unit: order.unit,
      summary: `${order.number}: receipt ${number}, ${good} good${rejected ? `, ${rejected} rejected` : ''}${scrapped.length ? ', wastage recorded' : ''}`,
      metadata: { receipt: number, unitCost, charges }, session,
    });
    return { order, receipt: number };
  });
}

// ------------------------------------------------------------------- return

async function returnMaterial(id, data, user) {
  return runInTransaction(async (session) => {
    const order = await loadOrder(id, user, session);
    assertState(order, OPEN_STATES, 'given material back');
    const lines = mergeLines(data.lines);
    if (!lines.length) throw AppError.badRequest('Enter a quantity for at least one material', 'NO_LINES');
    const over = lines.filter((l) => l.quantity > atWorker(materialOf(order, l.product)) + EPSILON);
    if (over.length) {
      const codes = await codesOf(over.map((l) => l.product), session);
      const detail = over.map((l) => `${codes.get(l.product)}: ${atWorker(materialOf(order, l.product))} at the job worker`).join('; ');
      throw AppError.badRequest(`That is more than the job worker has (${detail})`, 'EXCEEDS_AT_WORKER');
    }

    const unit = await BusinessUnit.findById(order.unit).select('code').session(session).lean();
    const number = await nextDocumentNumber('JRN', unit.code, session);
    const back = [];
    for (const l of lines) {
      const out = await inventory.issueStock({
        unitId: order.unit, warehouseId: order.workerWarehouse, productId: l.product, quantity: l.quantity,
        type: 'JOB_WORK_RETURN', reference: ref(order, number), note: data.note, user, session,
      });
      await inventory.receiveStock({
        unitId: order.unit, warehouseId: order.warehouse, productId: l.product, quantity: l.quantity,
        unitCost: out.avgCost, type: 'JOB_WORK_RETURN', reference: ref(order, number), note: data.note, user, session,
      });
      const material = materialOf(order, l.product);
      material.returnedQuantity = roundQty(material.returnedQuantity + l.quantity);
      back.push({ product: l.product, quantity: l.quantity, unitCost: roundTo(out.avgCost, 4) });
    }
    order.returns.push({ number, at: clock.now(), by: user._id, lines: back, note: data.note });
    settleStatus(order);
    await order.save({ session });

    await audit.record({
      user, action: 'jobwork.return', entity: 'JobWorkOrder', entityId: order._id, unit: order.unit,
      summary: `${order.number}: ${number}, ${back.length} material(s) returned unused`, session,
    });
    return { order, return: number };
  });
}

// -------------------------------------------------------------------- close

// Finishes the order now. Material still at the job worker must either come
// back first or be written off here (wastage, with a reason) - it is never
// silently left in the job worker's warehouse.
async function closeOrder(id, data, user) {
  return runInTransaction(async (session) => {
    const order = await loadOrder(id, user, session);
    assertState(order, OPEN_STATES, 'closed');
    const left = order.materials.filter((m) => atWorker(m) > EPSILON);

    if (left.length && !data.writeOff) {
      const codes = await codesOf(left.map((m) => m.product), session);
      throw AppError.conflict(
        `Material is still at the job worker: ${left.map((m) => `${atWorker(m)} ${codes.get(String(m.product))}`).join(', ')}. Record its return, or close with "write off" if it won't come back.`,
        'MATERIAL_AT_JOB_WORKER',
      );
    }
    if (data.writeOff && !data.note) throw AppError.badRequest('Say why the material is being written off', 'NOTE_REQUIRED');

    let written = null;
    if (left.length) {
      const unit = await BusinessUnit.findById(order.unit).select('code').session(session).lean();
      const number = await nextDocumentNumber('JRN', unit.code, session);
      const lines = [];
      for (const m of left) {
        const qty = atWorker(m);
        const row = await inventory.issueStock({
          unitId: order.unit, warehouseId: order.workerWarehouse, productId: m.product, quantity: qty,
          type: 'JOB_WORK_SCRAP', reference: ref(order, number), note: data.note, user, session,
        });
        m.scrapQuantity = roundQty(m.scrapQuantity + qty);
        lines.push({ product: m.product, quantity: qty, unitCost: roundTo(row.avgCost, 4) });
      }
      order.returns.push({ number, at: clock.now(), by: user._id, lines, writtenOff: true, note: data.note });
      written = { number, value: roundMoney(lines.reduce((s, l) => s + l.quantity * l.unitCost, 0)) };
    }

    order.shortClosed = order.receivedQuantity + order.rejectedQuantity + EPSILON < order.quantity;
    order.status = 'completed';
    order.completedAt = clock.now();
    if (data.note) order.notes = [order.notes, `Closed: ${data.note}`].filter(Boolean).join('\n').slice(0, 500);
    await order.save({ session });

    await audit.record({
      user, action: 'jobwork.close', entity: 'JobWorkOrder', entityId: order._id, unit: order.unit,
      summary: `${order.number} closed${order.shortClosed ? ` short (${order.receivedQuantity} of ${order.quantity} received)` : ''}${written ? `, material written off (${written.value})` : ''}`,
      metadata: { writtenOff: written }, session,
    });
    return order;
  });
}

async function cancelOrder(id, data, user) {
  return runInTransaction(async (session) => {
    const order = await loadOrder(id, user, session);
    if (order.status !== 'open') {
      throw AppError.badRequest(`${order.number} already has material at the job worker. Record its return and close the order instead.`, 'INVALID_STATUS');
    }
    order.status = 'cancelled';
    order.cancelledAt = clock.now();
    await order.save({ session });
    await audit.record({ user, action: 'jobwork.cancel', entity: 'JobWorkOrder', entityId: order._id, unit: order.unit, summary: `${order.number} cancelled${data?.note ? `: ${data.note}` : ''}`, session });
    return order;
  });
}

// --------------------------------------------------------------------- read

// The material account and costing for one order, worked out from its own
// documents: what is still out, what the standard use for the pieces made
// would have been, and the difference.
function summarise(order) {
  const processed = order.receivedQuantity + order.rejectedQuantity;
  const materials = order.materials.map((m) => {
    const standard = roundQty((m.plannedQuantity / order.quantity) * processed);
    return {
      ...m,
      atWorker: atWorker(m),
      standardForProcessed: standard,
      variance: roundQty(m.consumedQuantity + m.scrapQuantity - standard),
    };
  });
  const receiptCost = order.receipts.reduce((s, r) => s + r.materialCost + r.scrapCost + r.charges, 0);
  const now = clock.now();
  const open = OPEN_STATES.includes(order.status);
  const gstDueBy = order.firstIssuedAt && open && anythingAtWorker(order) ? new Date(new Date(order.firstIssuedAt).getTime() + GST_RETURN_DAYS * DAY) : null;
  return {
    materials,
    costing: {
      materialCost: roundMoney(order.receipts.reduce((s, r) => s + r.materialCost, 0)),
      scrapCost: roundMoney(order.receipts.reduce((s, r) => s + r.scrapCost, 0)),
      charges: roundMoney(order.totalCharges),
      averageUnitCost: order.receivedQuantity > EPSILON ? roundTo(receiptCost / order.receivedQuantity, 4) : 0,
    },
    pendingQuantity: roundQty(Math.max(0, order.quantity - order.receivedQuantity - order.rejectedQuantity)),
    overdue: Boolean(order.expectedDate && open && new Date(order.expectedDate) < now),
    gstDueBy,
    gstOverdue: Boolean(gstDueBy && gstDueBy < now),
  };
}

async function listOrders(query, user) {
  const filter = unitScope(user, query.unit);
  if (query.status) filter.status = query.status;
  if (query.jobWorker) filter.jobWorker = query.jobWorker;
  if (query.product) filter.product = query.product;
  if (query.open) filter.status = { $in: ['open', ...OPEN_STATES] };
  if (query.search) filter.$or = [{ number: new RegExp(escapeRegex(query.search), 'i') }, { process: new RegExp(escapeRegex(query.search), 'i') }, { 'issues.number': new RegExp(`^${escapeRegex(query.search)}`, 'i') }];
  const page = await paginate(JobWorkOrder, filter, query, { sort: { createdAt: -1 }, populate: POPULATE });
  return { ...page, data: page.data.map((o) => ({ ...o, summary: summarise(o) })) };
}

async function getOrder(id, user) {
  const order = await JobWorkOrder.findById(id)
    .populate([...POPULATE, { path: 'issues.lines.product', select: 'code name uom' }, { path: 'receipts.consumed.product', select: 'code name uom' }, { path: 'receipts.scrap.product', select: 'code name uom' }, { path: 'returns.lines.product', select: 'code name uom' }, { path: 'createdBy', select: 'name' }])
    .lean();
  if (!order) throw AppError.notFound('Job work order');
  assertUnitAccess(user, order.unit._id);
  return { ...order, summary: summarise(order) };
}

// Everything a printed delivery challan needs (CGST Rule 45): who sends,
// who receives, what, how much and its value, and why it isn't a sale.
async function getChallan(id, number, user) {
  const order = await getOrder(id, user);
  const issue = order.issues.find((i) => i.number === number);
  if (!issue) throw AppError.notFound('Challan');
  const [tenant, unit, worker] = await Promise.all([
    Tenant.findById(currentTenant()).select('name gstin').lean(),
    BusinessUnit.findById(order.unit._id).select('code name address brand').lean(),
    Supplier.findById(order.jobWorker._id).select('code name address taxId phone').lean(),
  ]);
  const brand = unit.brand ? await Brand.findById(unit.brand).select('name legalName gstin').lean() : null;
  const lines = issue.lines.map((l) => ({
    code: l.product.code, name: l.product.name, uom: l.product.uom, quantity: l.quantity, rate: l.unitCost, value: roundMoney(l.quantity * l.unitCost),
  }));
  return {
    number: issue.number,
    date: issue.at,
    order: order.number,
    process: order.process,
    vehicleNumber: issue.vehicleNumber || null,
    note: issue.note || null,
    from: {
      name: brand?.legalName || tenant.name,
      brand: brand?.name || null,
      gstin: brand?.gstin || tenant.gstin || null,
      unit: `${unit.name} (${unit.code})`,
      address: unit.address || null,
    },
    to: { name: worker.name, code: worker.code, gstin: worker.taxId || null, address: worker.address || null, phone: worker.phone || null },
    lines,
    totalQuantity: roundQty(lines.reduce((s, l) => s + l.quantity, 0)),
    totalValue: roundMoney(lines.reduce((s, l) => s + l.value, 0)),
    purpose: 'Goods sent for job work and to be returned. Not a supply (CGST Act, section 143; delivery challan under CGST Rule 45).',
  };
}

// Per job worker: the value of our material they hold, open and late orders,
// and the earliest GST return-by date among open orders.
async function jobWorkerSummary(query, user) {
  const scope = unitScope(user, query.unit);
  const [held, orders] = await Promise.all([
    Inventory.aggregate([
      { $match: { ...scope, atJobWorker: true, quantity: { $gt: EPSILON } } },
      { $lookup: { from: 'warehouses', localField: 'warehouse', foreignField: '_id', as: 'w' } },
      { $unwind: '$w' },
      { $group: { _id: '$w.jobWorker', items: { $sum: 1 }, value: { $sum: { $multiply: ['$quantity', '$avgCost'] } } } },
    ]),
    JobWorkOrder.find({ ...scope, status: { $in: ['open', ...OPEN_STATES] } }).select('jobWorker status expectedDate firstIssuedAt materials').lean(),
  ]);
  const workers = await Supplier.find({ jobWorker: true }).select('code name phone active').sort({ name: 1 }).lean();
  const now = clock.now();
  return workers.map((w) => {
    const h = held.find((x) => String(x._id) === String(w._id));
    const mine = orders.filter((o) => String(o.jobWorker) === String(w._id));
    const out = mine.filter((o) => o.firstIssuedAt && o.materials.some((m) => atWorker(m) > EPSILON));
    const firstOut = out.length ? new Date(Math.min(...out.map((o) => new Date(o.firstIssuedAt).getTime()))) : null;
    const gstDueBy = firstOut ? new Date(firstOut.getTime() + GST_RETURN_DAYS * DAY) : null;
    return {
      ...w,
      openOrders: mine.length,
      overdueOrders: mine.filter((o) => o.expectedDate && new Date(o.expectedDate) < now && o.status !== 'open').length,
      itemsHeld: h?.items || 0,
      valueHeld: roundMoney(h?.value || 0),
      gstDueBy,
      gstOverdue: Boolean(gstDueBy && gstDueBy < now),
    };
  });
}

module.exports = {
  createOrder, issueMaterials, receiveGoods, returnMaterial, closeOrder, cancelOrder,
  listOrders, getOrder, getChallan, jobWorkerSummary, summarise, workerWarehouse, GST_RETURN_DAYS,
};
