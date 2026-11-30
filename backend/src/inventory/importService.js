// Stock files: CSV or Excel (and, from Stage 5, a TallyPrime stock read) into
// the central stock ledger.
//
//   upload -> columns detected -> mapping -> preview (every row checked)
//          -> confirm -> applied row by row -> history
//
// Business rules that matter:
//
// 1. A file never overwrites newer movements. A stock count is "as of" a
//    moment. We work out what our books said at that moment, and apply only
//    the difference:
//        books then  = current balance - net movements since asOf
//        change      = counted quantity - books then
//    So if the shelf was counted on Monday and 5 were sold on Tuesday, the
//    Tuesday sale is kept.
// 2. An older count can't replace a newer one. If the same item/warehouse
//    already got a count dated after this file's date, the row goes to
//    "review" and a person decides.
// 3. Nothing goes below what is reserved or on hold - those rows go to review.
// 4. Each row is applied in its own transaction, and the row is marked
//    "applied" inside that same transaction. A crash halfway and a re-run
//    never apply a row twice.
// 5. Files only ever write to central stock. Channels hear about it through
//    the normal stock-changed event and sync jobs.

const crypto = require('crypto');
const mongoose = require('mongoose');
const { StockImport, StockImportRow, Product, Warehouse, Inventory, StockMovement, BusinessUnit } = require('../models');
const inventory = require('./inventoryService');
const { checkUpload } = require('../security/uploads');
const { parseSpreadsheet, withLineNumbers, excelSerialToDate, toCsv } = require('../utils/spreadsheet');
const { toCatalogKey, escapeRegex } = require('../utils/text');
const { runInTransaction } = require('../utils/transaction');
const { nextSequence } = require('../services/numberingService');
const { assertUnitAccess, unitScope } = require('../services/accessService');
const audit = require('../services/auditService');
const events = require('../events');
const { currentTenant } = require('../security/tenantContext');
const clock = require('../utils/clock');
const AppError = require('../utils/AppError');

// Files with more lines to apply than this go to the background worker.
const settings = { inlineLimit: 300 };
const EPS = 1e-9;
const round3 = (n) => Math.round(n * 1000) / 1000;
const oid = (v) => new mongoose.Types.ObjectId(String(v?._id ?? v));

// ---------------------------------------------------------------- columns

// Header words we recognise, best match first. Tally's own export names are
// included ("Closing Quantity", "Name of Item", "Godown").
const SYNONYMS = {
  sku: ['sku', 'company sku', 'sku code', 'item code', 'product code', 'code', 'part no', 'part number', 'stock item', 'name of item', 'particulars'],
  quantity: ['quantity', 'qty', 'closing quantity', 'closing qty', 'closing stock', 'closing balance', 'stock', 'on hand', 'physical stock', 'counted', 'count', 'balance'],
  warehouse: ['warehouse', 'warehouse code', 'godown', 'location', 'store'],
  unitCost: ['unit cost', 'cost', 'rate', 'closing rate', 'cost price', 'avg cost', 'average cost', 'price'],
  name: ['item name', 'name', 'description', 'product name', 'product'],
};
const norm = (h) => String(h || '').toLowerCase().replace(/[_\-./]+/g, ' ').replace(/\s+/g, ' ').trim();

function suggestMapping(headers) {
  const mapping = {};
  const used = new Set();
  for (const field of ['sku', 'quantity', 'warehouse', 'unitCost', 'name']) {
    for (const word of SYNONYMS[field]) {
      const i = headers.findIndex((h, idx) => !used.has(idx) && norm(h) === word);
      if (i >= 0) { mapping[field] = i; used.add(i); break; }
    }
  }
  return mapping;
}

// The header is the first of the top 10 lines that names at least two of our
// fields; files often start with a title like "Stock Summary - 1 Nov".
function findHeader(rows) {
  let best = { index: 0, score: 0 };
  rows.slice(0, 10).forEach((r, index) => {
    const score = Object.keys(suggestMapping(r.cells)).length;
    if (score > best.score) best = { index, score };
  });
  return best.index;
}

// "1,23,456.50" -> 123456.5. Anything else that isn't a plain number is null.
function parseNumber(text) {
  const t = String(text ?? '').trim().replace(/,/g, '');
  if (t === '') return undefined;
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}

// A date-only value means "end of that day, India time" - the usual meaning
// of a closing stock figure. For today that moment hasn't come yet, so a count
// dated today means "as of now".
function parseAsOf(value) {
  if (!value) return clock.now();
  if (value instanceof Date) return value;
  const serial = excelSerialToDate(value);
  if (serial) return serial;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const endOfDay = new Date(`${value}T23:59:59.999+05:30`);
    const now = clock.now();
    const isToday = endOfDay > now && endOfDay.getTime() - now.getTime() < 24 * 3600 * 1000;
    return isToday ? now : endOfDay;
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw AppError.badRequest('The stock date is not a valid date', 'INVALID_DATE');
  return d;
}

// ---------------------------------------------------------------- steps

async function loadImport(id, user) {
  if (!mongoose.isValidObjectId(id)) throw AppError.notFound('Stock import');
  const imp = await StockImport.findById(id);
  if (!imp) throw AppError.notFound('Stock import');
  assertUnitAccess(user, imp.unit);
  return imp;
}

// Step 1: read the file and guess the columns. Nothing is checked against
// stock yet.
async function createImport({ buffer, originalName, unit, source }, user) {
  assertUnitAccess(user, unit);
  const unitDoc = await BusinessUnit.findById(unit).lean();
  if (!unitDoc) throw AppError.notFound('Business unit');
  const file = checkUpload({ buffer, originalName });
  const rows = withLineNumbers(parseSpreadsheet(buffer, file.kind));
  if (rows.length < 2) throw AppError.badRequest('The file needs a header line and at least one line of stock', 'FILE_NO_ROWS');

  const headerIndex = findHeader(rows);
  const headers = rows[headerIndex].cells;
  const dataRows = rows.slice(headerIndex + 1);
  if (!dataRows.length) throw AppError.badRequest('There are no stock lines under the header', 'FILE_NO_ROWS');

  const fileHash = crypto.createHash('sha256').update(buffer).digest('hex');
  const earlier = await StockImport.findOne({ fileHash, status: { $in: ['completed', 'completed_with_issues', 'applying'] } }).select('_id number').lean();
  const seq = await nextSequence('IMP');

  const imp = await StockImport.create({
    number: `IMP-${String(seq).padStart(5, '0')}`,
    unit: unitDoc._id,
    source: source || file.kind,
    fileName: file.name,
    fileSize: file.size,
    fileHash,
    headers,
    headerRow: rows[headerIndex].line,
    mapping: suggestMapping(headers),
    duplicateOf: earlier?._id,
    summary: { total: dataRows.length },
    user: user?._id,
  });

  for (let i = 0; i < dataRows.length; i += 1000) {
    await StockImportRow.insertMany(dataRows.slice(i, i + 1000).map((r) => ({ import: imp._id, line: r.line, raw: r.cells })), { ordered: false });
  }
  await audit.record({ user, action: 'import.upload', entity: 'StockImport', entityId: imp._id, unit: imp.unit, summary: `Stock file ${file.name} uploaded (${dataRows.length} lines) as ${imp.number}` });
  return getImport(imp._id, user);
}

// Works out every row's figures. Used by the preview and again (inside the
// row's transaction) when applying, because stock may have moved in between.
async function evaluateRows(imp, rows, session) {
  const unitId = imp.unit;
  // Job worker warehouses are counted through their job work orders, not files.
  const warehouses = await Warehouse.find({ unit: unitId, kind: { $ne: 'job_worker' } }).session(session || null).lean();
  const byCode = new Map(warehouses.map((w) => [w.code.toUpperCase(), w]));
  const fallback = imp.defaultWarehouse
    ? warehouses.find((w) => String(w._id) === String(imp.defaultWarehouse))
    : warehouses.find((w) => w.isDefault);

  // Items by company SKU and by item code, in one query.
  const keys = [...new Set(rows.map((r) => r.sku).filter(Boolean))];
  const products = keys.length
    ? await Product.find({ unit: unitId, $or: [{ catalogKey: { $in: keys.map(toCatalogKey) } }, { code: { $in: keys.map((k) => k.toUpperCase()) } }] }).session(session || null).lean()
    : [];
  const byKey = new Map(products.filter((p) => p.catalogKey).map((p) => [p.catalogKey, p]));
  const byItemCode = new Map(products.map((p) => [p.code.toUpperCase(), p]));

  // Last resort: the exact item name (Tally's Stock Summary lists names, not
  // codes). Only used when exactly one item in the unit has that name.
  const unmatched = keys.filter((k) => !byItemCode.has(k.toUpperCase()) && !products.some((p) => p.catalogKey === toCatalogKey(k)));
  const byName = new Map();
  if (unmatched.length) {
    const named = await Product.find({ unit: unitId, name: { $in: unmatched } }).collation({ locale: 'en', strength: 2 }).session(session || null).lean();
    const seenNames = new Map();
    for (const p of named) seenNames.set(p.name.toLowerCase(), [...(seenNames.get(p.name.toLowerCase()) || []), p]);
    for (const [name, list] of seenNames) if (list.length === 1) byName.set(name, list[0]);
  }

  // First pass: match and validate each line on its own.
  const seen = new Map();
  for (const r of rows) {
    Object.assign(r, { status: 'ok', code: undefined, message: undefined, product: undefined, warehouse: undefined, current: undefined, ledgerAtAsOf: undefined, change: undefined, laterMovements: undefined });
    const fail = (code, message, status = 'error') => Object.assign(r, { status, code, message });

    if (!r.sku) { fail('MISSING_SKU', 'No SKU or item code on this line'); continue; }
    if (r.quantity === undefined) { fail('MISSING_QUANTITY', 'No quantity on this line'); continue; }
    if (r.quantity === null) { fail('INVALID_QUANTITY', `"${r.rawQuantity}" is not a number`); continue; }
    if (r.quantity < 0) { fail('NEGATIVE_QUANTITY', 'Quantities can\'t be negative'); continue; }
    if (r.unitCost === null) { fail('INVALID_COST', `Cost "${r.rawCost}" is not a number`); continue; }
    if (r.unitCost !== undefined && r.unitCost < 0) { fail('INVALID_COST', 'Cost can\'t be negative'); continue; }

    const product = byItemCode.get(r.sku.toUpperCase()) || byKey.get(toCatalogKey(r.sku)) || byName.get(r.sku.toLowerCase());
    if (!product) { fail('UNKNOWN_SKU', `No item in this unit has the SKU, code or name "${r.sku}"`); continue; }
    const w = r.warehouseCode ? byCode.get(r.warehouseCode.toUpperCase()) : fallback;
    if (!w) { fail('UNKNOWN_WAREHOUSE', `No warehouse "${r.warehouseCode}" in this unit`); continue; }
    Object.assign(r, { product: product._id, productCode: product.code, productName: product.name, warehouse: w._id, warehouseCode: w.code, _active: w.active, _productActive: product.active !== false });

    const key = `${w._id}:${product._id}`;
    if (seen.has(key)) {
      const first = seen.get(key);
      fail('DUPLICATE_ROW', `${product.code} in ${w.code} is also on line ${first.line} - keep only one`);
      if (first.status !== 'error' || first.code !== 'DUPLICATE_ROW') Object.assign(first, { status: 'error', code: 'DUPLICATE_ROW', message: `${product.code} in ${w.code} is also on line ${r.line} - keep only one` });
      continue;
    }
    seen.set(key, r);
  }

  const valid = rows.filter((r) => r.product && r.status !== 'error');
  if (!valid.length) return rows;
  const pairs = valid.map((r) => ({ warehouse: r.warehouse, product: r.product }));
  const k = (w, p) => `${w}:${p}`;

  const stockRows = await Inventory.find({ $or: pairs }).session(session || null).lean();
  const stock = new Map(stockRows.map((s) => [k(s.warehouse, s.product), s]));

  // Net movements after the file's date, per item and warehouse.
  const later = new Map();
  if (imp.mode === 'set') {
    // Corrections made by newer stock counts are not real movements: if a
    // person decides this older count is right after all, those corrections
    // must not be counted again on top.
    const newerCounts = await StockImport.find({ _id: { $ne: imp._id }, mode: 'set', asOf: { $gt: imp.asOf } }).distinct('_id').session(session || null);
    const moved = await StockMovement.aggregate([
      {
        $match: {
          occurredAt: { $gt: imp.asOf },
          $or: pairs.map((p) => ({ warehouse: oid(p.warehouse), product: oid(p.product) })),
          ...(newerCounts.length && { $nor: [{ type: 'STOCK_IMPORT', 'reference.id': { $in: newerCounts } }] }),
        },
      },
      { $group: { _id: { w: '$warehouse', p: '$product' }, q: { $sum: '$quantity' } } },
    ]).session(session || null);
    for (const m of moved) later.set(k(m._id.w, m._id.p), m.q);
  }

  // Newer stock counts already applied for the same item and warehouse.
  const newer = new Map();
  if (imp.mode === 'set') {
    const counts = await StockImportRow.find({
      import: { $ne: imp._id }, status: 'applied', appliedAsOf: { $gt: imp.asOf }, $or: pairs,
    }).select('warehouse product appliedAsOf import').populate('import', 'number').session(session || null).lean();
    for (const c of counts) newer.set(k(c.warehouse, c.product), c);
  }

  for (const r of valid) {
    const s = stock.get(k(r.warehouse, r.product));
    const current = round3(s?.quantity || 0);
    const committed = round3((s?.reserved || 0) + (s?.blocked || 0));
    r.current = current;
    if (imp.mode === 'set') {
      const laterNet = round3(later.get(k(r.warehouse, r.product)) || 0);
      r.laterMovements = laterNet;
      r.ledgerAtAsOf = round3(current - laterNet);
      r.change = round3(r.quantity - r.ledgerAtAsOf);
    } else {
      r.change = round3(r.quantity);
    }
    const after = round3(current + r.change);
    const newerCount = newer.get(k(r.warehouse, r.product));

    if (Math.abs(r.change) < EPS) Object.assign(r, { status: 'unchanged', message: 'Already matches' });
    else if (newerCount) {
      Object.assign(r, { status: 'review', code: 'NEWER_COUNT', message: `A newer count (${newerCount.import?.number}, ${newerCount.appliedAsOf.toISOString().slice(0, 10)}) was already applied for this item` });
    } else if (after < -EPS) {
      Object.assign(r, { status: 'review', code: 'NEGATIVE_RESULT', message: `Would leave ${after} on hand` });
    } else if (r.change < 0 && after + EPS < committed) {
      Object.assign(r, { status: 'review', code: 'BELOW_COMMITTED', message: `Would leave ${after}, but ${committed} is reserved or on hold` });
    } else if (r.change > 0 && !r._active) {
      Object.assign(r, { status: 'error', code: 'WAREHOUSE_INACTIVE', message: `Warehouse ${r.warehouseCode} is switched off and can't receive stock` });
    } else if (!r._productActive) {
      Object.assign(r, { status: 'warning', code: 'ITEM_INACTIVE', message: 'This item is switched off' });
    } else if (r.laterMovements) {
      Object.assign(r, { status: 'warning', code: 'LATER_MOVEMENTS', message: `${Math.abs(r.laterMovements)} moved ${r.laterMovements > 0 ? 'in' : 'out'} since the file date - those movements are kept` });
    }
  }
  return rows;
}

function readRow(row, mapping) {
  const cell = (field) => (mapping[field] === undefined || mapping[field] === null ? '' : String(row.raw[mapping[field]] ?? '').trim());
  const rawQuantity = cell('quantity');
  const rawCost = cell('unitCost');
  return {
    line: row.line,
    _id: row._id,
    sku: cell('sku') || undefined,
    warehouseCode: cell('warehouse') || undefined,
    rawQuantity,
    rawCost,
    quantity: parseNumber(rawQuantity),
    unitCost: parseNumber(rawCost),
  };
}

const ROW_FIELDS = ['status', 'code', 'message', 'sku', 'warehouseCode', 'quantity', 'unitCost', 'product', 'productCode', 'productName', 'warehouse', 'current', 'ledgerAtAsOf', 'change', 'laterMovements'];
const isSet = (v) => v !== undefined && v !== null;
const pick = (r) => Object.fromEntries(ROW_FIELDS.filter((f) => isSet(r[f])).map((f) => [f, r[f]]));
// $set for the fields we have, $unset for the rest, so a re-preview never
// leaves an old message or figure behind.
const rowUpdate = (r) => {
  const unset = Object.fromEntries(ROW_FIELDS.filter((f) => !isSet(r[f])).map((f) => [f, 1]));
  return { $set: pick(r), ...(Object.keys(unset).length && { $unset: unset }) };
};

async function refreshSummary(imp) {
  const counts = await StockImportRow.aggregate([
    { $match: { import: imp._id } },
    {
      $group: {
        _id: '$status', n: { $sum: 1 },
        in: { $sum: { $cond: [{ $gt: ['$change', 0] }, '$change', 0] } },
        out: { $sum: { $cond: [{ $lt: ['$change', 0] }, '$change', 0] } },
      },
    },
  ]);
  const summary = { total: 0, ok: 0, warning: 0, error: 0, review: 0, applied: 0, skipped: 0, unchanged: 0, quantityIn: 0, quantityOut: 0 };
  for (const c of counts) {
    summary[c._id] = c.n;
    summary.total += c.n;
    if (['ok', 'warning', 'applied'].includes(c._id)) { summary.quantityIn += c.in; summary.quantityOut += c.out; }
  }
  summary.quantityIn = round3(summary.quantityIn);
  summary.quantityOut = round3(Math.abs(summary.quantityOut));
  imp.summary = summary;
  return summary;
}

// Step 2: the user confirms (or corrects) the columns and settings; every
// row is checked against current stock. Can be repeated until confirmed.
async function preview(id, { mapping, mode, asOf, warehouse }, user) {
  const imp = await loadImport(id, user);
  if (!['mapping', 'previewed'].includes(imp.status)) throw AppError.badRequest(`This import is ${imp.status} and can't be changed`, 'INVALID_STATUS');
  const cols = imp.headers.length;
  for (const [field, index] of Object.entries(mapping)) {
    if (index !== null && index !== undefined && (index < 0 || index >= Math.max(cols, 1) + 20)) throw AppError.badRequest(`Column for ${field} is out of range`, 'VALIDATION_ERROR');
  }
  if (mapping.sku === undefined || mapping.sku === null) throw AppError.badRequest('Pick the column that holds the SKU or item code', 'MAPPING_REQUIRED');
  if (mapping.quantity === undefined || mapping.quantity === null) throw AppError.badRequest('Pick the column that holds the quantity', 'MAPPING_REQUIRED');

  if (warehouse) {
    const w = await Warehouse.findById(warehouse).lean();
    if (!w || String(w.unit) !== String(imp.unit)) throw AppError.badRequest('That warehouse is not in this unit', 'WAREHOUSE_MISMATCH');
    if (w.kind === 'job_worker') throw AppError.badRequest('Material at a job worker is updated through its job work order, not a stock file', 'JOB_WORKER_WAREHOUSE');
    imp.defaultWarehouse = w._id;
  } else imp.defaultWarehouse = undefined;
  const when = parseAsOf(asOf);
  if (when.getTime() > clock.now().getTime() + 5 * 60 * 1000) throw AppError.badRequest('The stock date can\'t be in the future', 'INVALID_DATE');
  imp.asOf = when;
  imp.mode = mode || 'set';
  const cleanMapping = Object.fromEntries(Object.entries(mapping).filter(([, v]) => v !== null && v !== undefined));
  imp.mapping = cleanMapping;

  const stored = await StockImportRow.find({ import: imp._id }).select('_id line raw').sort({ line: 1 }).lean();
  const rows = await evaluateRows(imp, stored.map((r) => readRow(r, cleanMapping)));
  for (let i = 0; i < rows.length; i += 500) {
    await StockImportRow.bulkWrite(rows.slice(i, i + 500).map((r) => ({ updateOne: { filter: { _id: r._id }, update: rowUpdate(r) } })));
  }
  imp.status = 'previewed';
  await refreshSummary(imp);
  await imp.save();
  return getImport(imp._id, user);
}

// Applies one row: re-check against current stock, write the movement and
// mark the row applied - all in one transaction.
async function applyRow(imp, rowId, user, { force = false } = {}) {
  return runInTransaction(async (session) => {
    const row = await StockImportRow.findById(rowId).session(session);
    if (!row || row.status === 'applied') return 'already';
    const fresh = readRow(row, Object.fromEntries(imp.mapping));
    const [checked] = await evaluateRows(imp, [fresh], session);
    // "Apply anyway" from review is only for a newer count; the other review
    // reasons (going negative, below reserved) the engine would refuse anyway.
    const canForce = force && checked.code === 'NEWER_COUNT';
    if (!['ok', 'warning'].includes(checked.status) && !canForce) {
      await StockImportRow.updateOne({ _id: row._id }, rowUpdate(checked), { session });
      return checked.status;
    }
    const reference = { kind: 'StockImport', id: imp._id, number: imp.number };
    const date = imp.asOf.toISOString().slice(0, 10);
    const note = imp.mode === 'set' ? `Stock count from ${imp.fileName} (as of ${date})` : `Quantities added from ${imp.fileName}`;
    const common = { unitId: imp.unit, warehouseId: checked.warehouse, productId: checked.product, type: 'STOCK_IMPORT', reference, note, user, session };
    try {
      if (checked.change > 0) {
        const s = await Inventory.findOne({ warehouse: checked.warehouse, product: checked.product }).session(session).lean();
        const unitCost = checked.unitCost ?? (s && s.quantity > 0 ? s.avgCost : undefined);
        await inventory.receiveStock({ ...common, quantity: checked.change, unitCost });
      } else {
        await inventory.issueStock({ ...common, quantity: -checked.change });
      }
    } catch (err) {
      if (err.code !== 'INSUFFICIENT_STOCK' && err.code !== 'WAREHOUSE_INACTIVE') throw err;
      // Throwing would roll back; we want the row's new status saved, so
      // the caller records it after this transaction.
      err.rowStatus = { status: 'review', code: err.code === 'INSUFFICIENT_STOCK' ? 'BELOW_COMMITTED' : err.code, message: err.message };
      throw err;
    }
    const update = rowUpdate({ ...checked, status: 'applied' });
    if (force) update.$set.decidedBy = user?._id;
    if (imp.mode === 'set') update.$set.appliedAsOf = imp.asOf;
    await StockImportRow.updateOne({ _id: row._id }, update, { session });
    return 'applied';
  }).catch(async (err) => {
    if (!err.rowStatus) throw err;
    await StockImportRow.updateOne({ _id: rowId }, { $set: err.rowStatus });
    return 'review';
  });
}

// Step 4: apply every ok/warning row. Safe to run again after a crash.
async function applyImport(id, user) {
  const imp = await StockImport.findById(id);
  if (!imp) throw Object.assign(new Error('Import not found'), { permanent: true });
  if (imp.status !== 'applying') return { status: imp.status };
  const pending = await StockImportRow.find({ import: imp._id, status: { $in: ['ok', 'warning'] } }).select('_id').sort({ line: 1 }).lean();
  for (const { _id } of pending) await applyRow(imp, _id, user);
  return finish(imp, user);
}

async function finish(imp, user) {
  const summary = await refreshSummary(imp);
  imp.status = summary.review || summary.error ? 'completed_with_issues' : 'completed';
  imp.completedAt = clock.now();
  const applied = await StockImportRow.find({ import: imp._id, status: 'applied' }).select('product').populate('product', 'catalogKey').lean();
  imp.affectedSkus = [...new Set(applied.map((r) => r.product?.catalogKey).filter(Boolean))].sort();
  await imp.save();
  await audit.record({ user, action: 'import.apply', entity: 'StockImport', entityId: imp._id, unit: imp.unit, summary: `${imp.number}: ${summary.applied} lines applied, ${summary.review} for review, ${summary.error} with errors`, metadata: summary });
  // Each applied row already announced "stock.changed" (models/Inventory.js);
  // this tells listeners the whole file is done.
  events.publish('import.completed', { tenant: String(currentTenant()), importId: String(imp._id), number: imp.number, skus: imp.affectedSkus });
  return { status: imp.status, summary };
}

// Step 3: confirm. Small files are applied straight away; big ones by the
// background worker (the screen polls).
async function confirm(id, { allowDuplicate = false } = {}, user) {
  const imp = await loadImport(id, user);
  if (imp.status !== 'previewed') throw AppError.badRequest(imp.status === 'mapping' ? 'Check the preview first' : `This import is already ${imp.status}`, imp.status === 'mapping' ? 'PREVIEW_REQUIRED' : 'INVALID_STATUS');
  if (imp.duplicateOf && !allowDuplicate) {
    const first = await StockImport.findById(imp.duplicateOf).select('number').lean();
    throw AppError.conflict(`This exact file was already imported as ${first?.number}. Tick "import again" if that is really what you want.`, 'DUPLICATE_FILE');
  }
  const toApply = imp.summary.ok + imp.summary.warning;
  if (!toApply) throw AppError.badRequest('There is nothing to apply - every line is unchanged, has an error or needs review', 'NOTHING_TO_APPLY');

  // Only one confirm wins, even if the button is pressed twice.
  const claim = (session) => StockImport.findOneAndUpdate(
    { _id: imp._id, status: 'previewed' },
    { $set: { status: 'applying', confirmedBy: user?._id, confirmedAt: clock.now() } },
    { new: true, session },
  );
  const notClaimed = () => AppError.badRequest('This import is already being applied', 'INVALID_STATUS');

  if (toApply <= settings.inlineLimit) {
    const claimed = await claim();
    if (!claimed) throw notClaimed();
    await applyImport(claimed._id, user);
    return getImport(claimed._id, user);
  }
  // Large files go to the queue. The claim and the job are written together
  // so a crash can't leave an import "applying" with no job to apply it.
  const queue = require('../queues');
  const claimedId = await runInTransaction(async (session) => {
    const claimed = await claim(session);
    if (!claimed) throw notClaimed();
    const job = await queue.enqueue('import.apply', { importId: String(claimed._id), userId: String(user?._id || '') }, { tenant: currentTenant(), dedupeKey: `import.apply:${claimed._id}`, session });
    await StockImport.updateOne({ _id: claimed._id }, { $set: { job: job._id } }, { session });
    return claimed._id;
  });
  return getImport(claimedId, user);
}

// After completion: a person decides each "review" row - apply anyway (only
// for a newer-count conflict) or skip.
async function review(id, decisions, user) {
  const imp = await loadImport(id, user);
  if (!['completed', 'completed_with_issues'].includes(imp.status)) throw AppError.badRequest('Review rows after the import has been applied', 'INVALID_STATUS');
  // Check every decision first, so a bad one doesn't leave half a batch done.
  const rows = await StockImportRow.find({ import: imp._id, line: { $in: decisions.map((d) => d.line) } }).lean();
  const byLine = new Map(rows.map((r) => [r.line, r]));
  for (const d of decisions) {
    const row = byLine.get(d.line);
    if (!row) throw AppError.badRequest(`Line ${d.line} is not in this import`, 'UNKNOWN_LINE');
    if (d.action === 'apply' && row.status === 'review' && row.code !== 'NEWER_COUNT') {
      throw AppError.badRequest(`Line ${d.line} can't be applied: ${row.message}`, 'CANNOT_APPLY');
    }
  }
  const results = [];
  for (const d of decisions) {
    const row = byLine.get(d.line);
    if (row.status !== 'review') results.push({ line: d.line, result: row.status });
    else if (d.action === 'skip') {
      await StockImportRow.updateOne({ _id: row._id, status: 'review' }, { $set: { status: 'skipped', decidedBy: user?._id } });
      results.push({ line: d.line, result: 'skipped' });
    } else results.push({ line: d.line, result: await applyRow(imp, row._id, user, { force: true }) });
  }
  await finish(imp, user);
  return { data: await getImport(imp._id, user), results };
}

async function cancel(id, user) {
  const imp = await loadImport(id, user);
  if (!['mapping', 'previewed'].includes(imp.status)) throw AppError.badRequest(`A ${imp.status} import can't be cancelled`, 'INVALID_STATUS');
  imp.status = 'cancelled';
  await imp.save();
  await audit.record({ user, action: 'import.cancel', entity: 'StockImport', entityId: imp._id, unit: imp.unit, summary: `${imp.number} cancelled` });
  return getImport(imp._id, user);
}

// ---------------------------------------------------------------- reading

async function getImport(id, user) {
  const imp = await StockImport.findById(id).populate('unit', 'code name').populate('defaultWarehouse', 'code name').populate('user', 'name').populate('confirmedBy', 'name').lean();
  if (!imp) throw AppError.notFound('Stock import');
  assertUnitAccess(user, imp.unit._id);
  const sample = await StockImportRow.find({ import: imp._id }).select('line raw').sort({ line: 1 }).limit(5).lean();
  return { ...imp, mapping: imp.mapping || {}, sample };
}

async function listRows(id, { status, search, page = 1, limit = 50 }, user) {
  const imp = await loadImport(id, user);
  const filter = { import: imp._id };
  if (status) filter.status = { $in: String(status).split(',') };
  if (search) filter.$or = [{ sku: new RegExp(escapeRegex(search), 'i') }, { productName: new RegExp(escapeRegex(search), 'i') }];
  const [items, total] = await Promise.all([
    StockImportRow.find(filter).sort({ line: 1 }).skip((page - 1) * limit).limit(limit).lean(),
    StockImportRow.countDocuments(filter),
  ]);
  return { data: items, pagination: { page, limit, total, pages: Math.ceil(total / limit) } };
}

async function listImports({ unit, status, page = 1, limit = 20 }, user) {
  const filter = { ...unitScope(user, unit) };
  if (status) filter.status = status;
  const [items, total] = await Promise.all([
    StockImport.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).populate('unit', 'code name').populate('user', 'name').lean(),
    StockImport.countDocuments(filter),
  ]);
  return { data: items, pagination: { page, limit, total, pages: Math.ceil(total / limit) } };
}

// Lines that were not applied, as a CSV the user can fix and upload again.
async function problemReport(id, user) {
  const imp = await loadImport(id, user);
  const rows = await StockImportRow.find({ import: imp._id, status: { $in: ['error', 'review', 'skipped'] } }).sort({ line: 1 }).lean();
  const out = [['Line', 'SKU', 'Warehouse', 'Quantity', 'Status', 'Problem', ...imp.headers]];
  for (const r of rows) out.push([r.line, r.sku || '', r.warehouseCode || '', r.quantity ?? '', r.status, r.message || '', ...(r.raw || [])]);
  return { fileName: `${imp.number}-problems.csv`, content: toCsv(out) };
}

function template() {
  return toCsv([
    ['SKU', 'Quantity', 'Warehouse', 'Unit cost'],
    ['PREMIUM-FAUCET', 25, 'MAIN', 1450],
    ['ANGLE-VALVE-15MM', 120, 'MAIN', ''],
  ]);
}

module.exports = {
  createImport, preview, confirm, applyImport, review, cancel, getImport, listRows, listImports, problemReport, template,
  // exported for tests
  suggestMapping, parseNumber, parseAsOf, settings,
};
