// Stock check: does every balance agree with its history and with the
// documents that should be holding stock?
//
// For each (warehouse, item):
//   quantity  should equal the sum of ledger quantities
//   blocked   should equal the sum of ledger blockedChange
//   reserved  should equal what open documents hold: started production
//             orders, confirmed sales orders, reserved channel orders
//
// "Fix" never changes physical stock. For quantity/blocked it writes a
// RECONCILIATION line so the ledger matches the balance the business has been
// working with (a physical count goes through Adjust, as before). For
// reserved it sets the hold to what the open documents say.
//
// All reads happen inside one transaction, so an order saved halfway through
// a check can't show up as a false difference. Fixing re-checks first.

const mongoose = require('mongoose');
const { Inventory, StockMovement, ProductionOrder, SalesOrder, ChannelOrder, Warehouse, Product, ReconciliationRun } = require('../models');
const AppError = require('../utils/AppError');
const clock = require('../utils/clock');
const { runInTransaction } = require('../utils/transaction');
const { roundQty, roundMoney } = require('../utils/numbers');
const audit = require('../services/auditService');

const EPS = 0.0005;
const key = (w, p) => `${w}:${p}`;
const oid = (v) => new mongoose.Types.ObjectId(String(v));

async function defaultWarehouses(unitFilter, session) {
  const rows = await Warehouse.find({ ...unitFilter, isDefault: true }).session(session).select('unit').lean();
  return new Map(rows.map((w) => [String(w.unit), String(w._id)]));
}

// What open documents say should be reserved, keyed by warehouse:product.
async function expectedReserved(unitFilter, session) {
  const defaults = await defaultWarehouses(unitFilter, session);
  const out = new Map();
  const add = (unit, warehouse, product, qty) => {
    if (!(qty > 0)) return;
    const w = String(warehouse || defaults.get(String(unit)));
    const k = key(w, product);
    out.set(k, roundQty((out.get(k) || 0) + qty));
  };
  const production = await ProductionOrder.find({ ...unitFilter, status: 'in_progress' }).session(session).select('unit warehouse materials').lean();
  for (const o of production) for (const m of o.materials) add(o.unit, o.warehouse, m.product, m.reservedQuantity);
  const sales = await SalesOrder.find({ ...unitFilter, status: 'confirmed', 'lines.reservedQuantity': { $gt: 0 } }).session(session).select('unit warehouse lines').lean();
  for (const o of sales) for (const l of o.lines) add(o.unit, o.warehouse, l.product, l.reservedQuantity);
  const channel = await ChannelOrder.find({ ...unitFilter, status: 'reserved' }).session(session).select('unit warehouse lines').lean();
  for (const o of channel) for (const l of o.lines) add(o.unit, o.warehouse, l.product, l.reservedQuantity);
  return out;
}

async function ledgerTotals(unitFilter, session) {
  const defaults = await defaultWarehouses(unitFilter, session);
  const rows = await StockMovement.aggregate([
    { $match: unitFilter },
    { $group: { _id: { unit: '$unit', warehouse: '$warehouse', product: '$product' }, quantity: { $sum: '$quantity' }, blocked: { $sum: { $ifNull: ['$blockedChange', 0] } } } },
  ]).session(session);
  const out = new Map();
  for (const r of rows) {
    const w = String(r._id.warehouse || defaults.get(String(r._id.unit)));
    const k = key(w, r._id.product);
    const prev = out.get(k) || { unit: r._id.unit, quantity: 0, blocked: 0 };
    out.set(k, { unit: r._id.unit, quantity: roundQty(prev.quantity + r.quantity), blocked: roundQty(prev.blocked + r.blocked) });
  }
  return out;
}

async function findIssues(unitFilter, session) {
  // One after another: a transaction's session can't run queries in parallel.
  const rows = await Inventory.find(unitFilter).session(session).lean();
  const ledger = await ledgerTotals(unitFilter, session);
  const reserved = await expectedReserved(unitFilter, session);
  const issues = [];
  const seenKeys = new Set();
  const push = (kind, base, expected, actual) => {
    if (Math.abs(expected - actual) > EPS) issues.push({ kind, ...base, expected: roundQty(expected), actual: roundQty(actual), difference: roundQty(actual - expected) });
  };
  for (const row of rows) {
    const k = key(row.warehouse, row.product);
    seenKeys.add(k);
    const base = { unit: row.unit, warehouse: row.warehouse, product: row.product };
    const l = ledger.get(k) || { quantity: 0, blocked: 0 };
    push('ledger_mismatch', base, l.quantity, row.quantity);
    push('blocked_mismatch', base, l.blocked, row.blocked || 0);
    push('reserved_mismatch', base, reserved.get(k) || 0, row.reserved || 0);
  }
  // History or holds for an item that has no balance row at all.
  for (const [k, l] of ledger) {
    if (seenKeys.has(k)) continue;
    const [w, p] = k.split(':');
    const base = { unit: l.unit, warehouse: oid(w), product: oid(p) };
    push('ledger_mismatch', base, l.quantity, 0);
    push('blocked_mismatch', base, l.blocked, 0);
  }
  for (const [k, qty] of reserved) {
    if (seenKeys.has(k)) continue;
    const [w, p] = k.split(':');
    const wh = await Warehouse.findById(w).session(session).select('unit').lean();
    push('reserved_mismatch', { unit: wh?.unit, warehouse: oid(w), product: oid(p) }, qty, 0);
  }
  return { rowsChecked: rows.length, issues };
}

async function label(issues, session) {
  const products = await Product.find({ _id: { $in: issues.map((i) => i.product) } }).session(session).select('code').lean();
  const warehouses = await Warehouse.find({ _id: { $in: issues.map((i) => i.warehouse) } }).session(session).select('code').lean();
  const pc = new Map(products.map((p) => [String(p._id), p.code]));
  const wc = new Map(warehouses.map((w) => [String(w._id), w.code]));
  return issues.map((i) => ({ ...i, productCode: pc.get(String(i.product)), warehouseCode: wc.get(String(i.warehouse)) }));
}

// Runs a check and saves it. `unit` limits it to one unit.
async function runCheck({ unit, trigger = 'manual' } = {}, user) {
  const unitFilter = unit ? { unit: oid(unit) } : {};
  const result = await runInTransaction(async (session) => {
    const found = await findIssues(unitFilter, session);
    return { ...found, issues: await label(found.issues, session) };
  });
  const [run] = await ReconciliationRun.create([{ unit: unit ? oid(unit) : undefined, rowsChecked: result.rowsChecked, issues: result.issues, user: user?._id, trigger }]);
  return run;
}

// Corrects what the last check found, after checking again inside the same
// transaction (things may have moved since).
async function fixRun(runId, user) {
  return runInTransaction(async (session) => {
    const run = await ReconciliationRun.findById(runId).session(session);
    if (!run) throw AppError.notFound('Stock check');
    if (run.fixedAt) throw AppError.badRequest('This check was already fixed - run a new one', 'ALREADY_FIXED');
    const unitFilter = run.unit ? { unit: run.unit } : {};
    const { issues: now } = await findIssues(unitFilter, session);
    const current = new Map(now.map((i) => [`${i.kind}:${key(i.warehouse, i.product)}`, i]));
    const reference = { kind: 'ReconciliationRun', id: run._id, number: `RC-${String(run._id).slice(-6).toUpperCase()}` };
    let fixed = 0;

    for (const issue of run.issues) {
      const live = current.get(`${issue.kind}:${key(issue.warehouse, issue.product)}`);
      if (!live) { issue.fixed = true; continue; } // sorted itself out meanwhile
      const row = await Inventory.findOne({ warehouse: live.warehouse, product: live.product }).session(session).lean();
      if (issue.kind === 'reserved_mismatch') {
        if (!row) continue;
        // Never hold more than physically exists.
        if (live.expected + (row.blocked || 0) > row.quantity + EPS) continue;
        await Inventory.updateOne({ _id: row._id }, { $set: { reserved: live.expected } }, { session });
      } else {
        const isQty = issue.kind === 'ledger_mismatch';
        await new StockMovement({
          unit: live.unit, warehouse: live.warehouse, product: live.product, type: 'RECONCILIATION',
          quantity: isQty ? live.difference : 0,
          blockedChange: isQty ? undefined : live.difference,
          balanceAfter: row ? row.quantity : 0,
          unitCost: row ? roundMoney(row.avgCost) : 0,
          value: isQty && row ? roundMoney(live.difference * row.avgCost) : 0,
          reference, note: isQty ? 'Ledger brought in line with the stock balance' : 'Hold history brought in line with the balance',
          user: user?._id, occurredAt: clock.now(),
        }).save({ session });
      }
      issue.fixed = true;
      fixed += 1;
    }
    run.fixedAt = clock.now();
    run.fixedBy = user?._id;
    await run.save({ session });
    await audit.record({ user, action: 'inventory.reconcile', entity: 'ReconciliationRun', entityId: run._id, unit: run.unit, summary: `Stock check fixed: ${fixed} of ${run.issues.length} differences corrected`, session });
    return run;
  });
}

async function listRuns({ unit, limit = 20 } = {}) {
  const filter = unit ? { unit: oid(unit) } : {};
  return ReconciliationRun.find(filter).sort({ createdAt: -1, _id: -1 }).limit(Math.min(100, limit)).populate('user', 'name').lean();
}

async function getRun(id) {
  if (!mongoose.isValidObjectId(id)) throw AppError.notFound('Stock check');
  const run = await ReconciliationRun.findById(id).populate('user', 'name').populate('fixedBy', 'name').lean();
  if (!run) throw AppError.notFound('Stock check');
  return run;
}

module.exports = { runCheck, fixRun, listRuns, getRun, findIssues };
