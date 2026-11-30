// Posting StockFlow's stock movements to Tally as vouchers - the outbox.
//
//   collect   reads new ledger lines, groups them per document into postings
//   lease     hands the next postings (with their voucher XML) to the bridge
//   result    the bridge reports what Tally answered
//
// Rules that keep Tally from being deducted twice (see TallyPosting.js too):
//   - only real stock movements are posted, never reservations or holds;
//   - a stock count that came FROM Tally is never posted back;
//   - each movement lands in exactly one posting (unique index);
//   - each posting has a fixed REMOTEID, so a resend alters, never duplicates.
//
// Movements are picked up by when they were recorded (their id's
// timestamp), not by their business date: a receipt entered today with last
// week's date still has to reach Tally. A short look-back covers transactions
// that committed a moment after they started.

const mongoose = require('mongoose');
const { StockMovement, StockImport, TallyPosting, ExternalItemLink, ExternalItem, Product, IntegrationConnection } = require('../../models');
const { retryDelay } = require('../../queues');
const connections = require('../core/connections');
const tally = require('./tallyService');
const audit = require('../../services/auditService');
const AppError = require('../../utils/AppError');
const clock = require('../../utils/clock');
const xml = require('../../../../shared/utilities/tallyXml');

const FAMILY_OF = {
  PURCHASE_RECEIPT: 'purchase',
  SALES_DISPATCH: 'sale',
  CHANNEL_DISPATCH: 'sale',
  CHANNEL_RETURN: 'sales_return',
  OPENING: 'adjustment',
  ADJUSTMENT_IN: 'adjustment',
  ADJUSTMENT_OUT: 'adjustment',
  STOCK_IMPORT: 'adjustment',
  RECONCILIATION: 'adjustment',
  PRODUCTION_CONSUMPTION: 'production',
  PRODUCTION_OUTPUT: 'production',
  WAREHOUSE_OUT: 'godown_transfer',
  WAREHOUSE_IN: 'godown_transfer',
  TRANSFER_OUT: 'unit_transfer',
  TRANSFER_IN: 'unit_transfer',
  TRANSFER_RETURN: 'unit_transfer',
  // Stage 9: material to and from a job worker is a move between godowns in
  // Tally (map the job worker's warehouse to its own godown); a receipt is a
  // production journal - material used up at the job worker, goods in here.
  JOB_WORK_ISSUE: 'godown_transfer',
  JOB_WORK_RETURN: 'godown_transfer',
  JOB_WORK_CONSUMPTION: 'production',
  JOB_WORK_SCRAP: 'production',
  JOB_WORK_OUTPUT: 'production',
};
// Never posted: STOCK_BLOCK / STOCK_UNBLOCK (nothing moved) and reservations
// (they don't write ledger lines at all).
const POSTABLE_TYPES = Object.keys(FAMILY_OF);
// Families written as a Stock Journal (stock in and out on one voucher).
const JOURNAL_FAMILIES = new Set(['adjustment', 'production', 'godown_transfer', 'unit_transfer']);

const LOOKBACK_MS = 10 * 60 * 1000;
const COLLECT_EVERY_MS = 15 * 1000;
const LEASE_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const SCAN_BATCH = 500;

const idFromTime = (date) => mongoose.Types.ObjectId.createFromTime(Math.floor(new Date(date).getTime() / 1000));

const NARRATION = {
  purchase: 'Goods received',
  sale: 'Goods dispatched',
  sales_return: 'Goods returned by customer',
  adjustment: 'Stock adjustment',
  production: 'Production',
  godown_transfer: 'Moved between godowns',
  unit_transfer: 'Stock transfer between units',
};

// ------------------------------------------------------------------ collect

async function missingLinks(conn, movements) {
  const productIds = [...new Set(movements.map((m) => String(m.product)))];
  const links = await ExternalItemLink.find({ connection: conn._id, product: { $in: productIds } }).select('product').lean();
  const linked = new Set(links.map((l) => String(l.product)));
  const missing = productIds.filter((p) => !linked.has(p));
  if (!missing.length) return [];
  const products = await Product.find({ _id: { $in: missing } }).select('code').lean();
  return products.map((p) => p.code).sort();
}

const blockedFields = (codes) => ({
  status: 'blocked',
  code: 'UNMAPPED_ITEM',
  lastError: `Not mapped to a Tally stock item: ${codes.join(', ')}. Map them under Tally > Item mapping.`.slice(0, 500),
});

// Finds ledger lines that are not in the outbox yet and adds them, grouped
// into one posting per document. Safe to run any number of times.
async function collect(conn, { force = false } = {}) {
  const now = new Date();
  if (!force && conn.outboxCheckedAt && now - conn.outboxCheckedAt < COLLECT_EVERY_MS) return { added: 0, skipped: true };
  const postFrom = conn.postFrom || conn.createdAt;
  const lookback = conn.outboxCheckedAt && conn.outboxCheckedAt - LOOKBACK_MS > postFrom ? idFromTime(conn.outboxCheckedAt - LOOKBACK_MS) : null;
  const floor = conn.postFromId || idFromTime(postFrom);
  let idRange = lookback && lookback.toHexString() > String(floor) ? { $gte: lookback } : { [conn.postFromId ? '$gt' : '$gte']: floor };
  let added = 0;
  for (;;) {
    const batch = await StockMovement.find({
      _id: idRange,
      unit: { $in: conn.units },
      type: { $in: POSTABLE_TYPES },
      quantity: { $ne: 0 },
    }).sort({ _id: 1 }).limit(SCAN_BATCH).lean();
    if (!batch.length) break;
    const known = await TallyPosting.find({ movements: { $in: batch.map((m) => m._id) } }).select('movements').lean();
    const done = new Set(known.flatMap((p) => p.movements.map(String)));
    added += await addPostings(conn, batch.filter((m) => !done.has(String(m._id))));
    if (batch.length < SCAN_BATCH) break;
    idRange = { $gt: batch[batch.length - 1]._id };
  }
  await IntegrationConnection.updateOne({ _id: conn._id }, { $set: { outboxCheckedAt: now } });
  conn.outboxCheckedAt = now;
  return { added };
}

async function addPostings(conn, movements) {
  if (!movements.length) return 0;
  // Stock counts read from Tally: Tally already has these figures.
  const importIds = movements.filter((m) => m.type === 'STOCK_IMPORT' && m.reference?.id).map((m) => m.reference.id);
  const fromTally = new Set(importIds.length
    ? (await StockImport.find({ _id: { $in: importIds }, source: 'tally' }).select('_id').lean()).map((i) => String(i._id))
    : []);

  const groups = new Map();
  for (const m of movements) {
    const family = FAMILY_OF[m.type];
    const key = `${family}:${m.unit}:${m.reference?.id || m._id}`;
    if (!groups.has(key)) groups.set(key, { family, unit: m.unit, reference: m.reference, movements: [] });
    groups.get(key).movements.push(m);
  }
  const types = tally.voucherTypes(conn);
  let added = 0;
  for (const g of groups.values()) {
    const first = g.movements[0];
    const key = `${g.family}:${g.reference?.id || 'none'}:${first._id}`;
    const doc = {
      connection: conn._id,
      key,
      family: g.family,
      unit: g.unit,
      movements: g.movements.map((m) => m._id),
      reference: g.reference,
      occurredAt: first.occurredAt,
      // Stable for ever: a resend with the same REMOTEID alters in Tally.
      remoteId: `SF-${conn._id}-${first._id}`,
      voucherType: types[g.family],
      status: 'pending',
      nextAttemptAt: clock.now(),
    };
    if (first.type === 'STOCK_IMPORT' && fromTally.has(String(first.reference?.id))) {
      Object.assign(doc, { status: 'skipped', code: 'FROM_TALLY', skippedReason: 'Stock count read from Tally - Tally already has these figures' });
    } else {
      const missing = await missingLinks(conn, g.movements);
      if (missing.length) Object.assign(doc, blockedFields(missing));
    }
    try {
      await TallyPosting.create(doc);
      added += 1;
    } catch (err) {
      if (err.code !== 11000) throw err; // collected by a parallel call - fine
    }
  }
  return added;
}

// Re-checks blocked postings after a mapping changed.
async function recheckBlocked(conn) {
  const blocked = await TallyPosting.find({ connection: conn._id, status: 'blocked' }).limit(5000);
  let released = 0;
  for (const p of blocked) {
    const movements = await StockMovement.find({ _id: { $in: p.movements } }).select('product').lean();
    const missing = await missingLinks(conn, movements);
    if (missing.length) {
      const { lastError } = blockedFields(missing);
      if (lastError !== p.lastError) await TallyPosting.updateOne({ _id: p._id }, { $set: { lastError } });
      continue;
    }
    await TallyPosting.updateOne({ _id: p._id, status: 'blocked' }, { $set: { status: 'pending', nextAttemptAt: clock.now() }, $unset: { code: 1, lastError: 1 } });
    released += 1;
  }
  return released;
}

// ------------------------------------------------------------------ build

// The voucher for one posting, using today's mappings (so a corrected godown
// or item mapping applies to everything still waiting).
async function buildXml(conn, posting) {
  const movements = await StockMovement.find({ _id: { $in: posting.movements } }).sort({ _id: 1 }).lean();
  const links = await ExternalItemLink.find({ connection: conn._id, product: { $in: movements.map((m) => m.product) } }).lean();
  const linkBy = new Map(links.map((l) => [String(l.product), l.externalId]));
  const externals = await ExternalItem.find({ connection: conn._id, externalId: { $in: links.map((l) => l.externalId) } }).select('externalId baseUnit').lean();
  const unitBy = new Map(externals.map((e) => [e.externalId, e.baseUnit]));
  const products = await Product.find({ _id: { $in: movements.map((m) => m.product) } }).select('code uom').lean();
  const productBy = new Map(products.map((p) => [String(p._id), p]));

  const missing = movements.filter((m) => !linkBy.has(String(m.product))).map((m) => productBy.get(String(m.product))?.code || String(m.product));
  if (missing.length) return { blocked: [...new Set(missing)].sort() };

  // Lines for the same item and godown are added up; a move between two
  // warehouses that share a Tally godown cancels out.
  const merged = new Map();
  for (const m of movements) {
    const item = linkBy.get(String(m.product));
    const godown = tally.godownFor(conn, m.warehouse);
    const k = `${item}\u0000${godown}`;
    const line = merged.get(k) || { item, godown, quantity: 0, value: 0, unit: unitBy.get(item) || productBy.get(String(m.product))?.uom || 'Nos' };
    line.quantity += m.quantity;
    line.value += Math.abs(m.quantity) * (m.unitCost || 0);
    merged.set(k, line);
  }
  const entries = [...merged.values()]
    .map((l) => ({ ...l, quantity: Math.round(l.quantity * 1000) / 1000 }))
    .filter((l) => Math.abs(l.quantity) > 1e-9)
    .map((l) => ({ item: l.item, godown: l.godown, quantity: l.quantity, unit: l.unit, rate: Math.round((l.value / Math.abs(l.quantity)) * 100) / 100 || 0 }));
  if (!entries.length) return { nothing: true };

  // Only real document numbers become the voucher number; generic labels
  // such as ADJUSTMENT would repeat on every voucher.
  const ref = posting.reference?.id ? posting.reference?.number : undefined;
  const note = movements.find((m) => m.note)?.note;
  const voucher = xml.buildVoucher({
    remoteId: posting.remoteId,
    voucherType: posting.voucherType || tally.voucherTypes(conn)[posting.family],
    date: posting.occurredAt || movements[0].occurredAt,
    number: ref,
    narration: `StockFlow: ${NARRATION[posting.family]}${ref ? ` ${ref}` : ''}${note ? ` - ${note}` : ''}`.slice(0, 250),
    journal: JOURNAL_FAMILIES.has(posting.family),
    entries,
  });
  return { xml: xml.importEnvelope(conn.external?.account, voucher), lines: entries.length };
}

// ------------------------------------------------------------------ bridge

// Hands the next postings to the bridge, oldest first (Tally may refuse an
// outward voucher if the inward one before it hasn't arrived). A posting the
// bridge took but never answered for comes back after LEASE_MS.
async function lease(conn, { limit = 10 } = {}) {
  if (!conn.enabled || conn.settings?.postingEnabled === false) return { postings: [], paused: true };
  if (!conn.external?.account) return { postings: [], reason: 'Choose which Tally company to post to (Integrations > Tally) first' };
  await collect(conn);
  const now = clock.now();
  const out = [];
  while (out.length < limit) {
    const p = await TallyPosting.findOneAndUpdate(
      {
        connection: conn._id,
        $or: [
          { status: { $in: ['pending', 'failed'] }, nextAttemptAt: { $lte: now } },
          { status: 'sending', leasedUntil: { $lt: now } },
        ],
      },
      { $set: { status: 'sending', leasedUntil: new Date(now.getTime() + LEASE_MS) }, $inc: { attempts: 1 } },
      { new: true, sort: { occurredAt: 1, _id: 1 } },
    );
    if (!p) break;
    const built = await buildXml(conn, p);
    if (built.blocked) {
      await TallyPosting.updateOne({ _id: p._id }, { $set: blockedFields(built.blocked), $inc: { attempts: -1 }, $unset: { leasedUntil: 1 } });
      continue;
    }
    if (built.nothing) {
      await TallyPosting.updateOne({ _id: p._id }, { $set: { status: 'skipped', code: 'NO_CHANGE_IN_TALLY', skippedReason: 'Both sides map to the same Tally godown, so Tally needs no voucher' }, $unset: { leasedUntil: 1 } });
      continue;
    }
    out.push({ id: p._id, remoteId: p.remoteId, voucherType: p.voucherType, reference: p.reference?.number, attempt: p.attempts, xml: built.xml });
  }
  return { postings: out };
}

// What Tally said. The bridge sends Tally's raw reply; we read it here with
// the same parser, so the rules for "did it work" live in one place.
async function result(conn, postingId, { response, error }) {
  if (!mongoose.isValidObjectId(postingId)) throw AppError.notFound('Posting');
  const p = await TallyPosting.findOne({ _id: postingId, connection: conn._id });
  if (!p) throw AppError.notFound('Posting');
  if (p.status === 'posted') return { status: 'posted', duplicate: true };
  if (p.status !== 'sending') return { status: p.status, ignored: true };

  const parsed = response ? xml.parseImportResponse(response) : { ok: false, message: error || 'No answer from Tally' };
  if (parsed.ok) {
    await TallyPosting.updateOne({ _id: p._id }, {
      $set: { status: 'posted', postedAt: clock.now(), tallyVoucherId: parsed.lastVchId },
      $unset: { leasedUntil: 1, lastError: 1, code: 1, nextAttemptAt: 1 },
    });
    await connections.markSuccess(conn);
    await connections.log(conn, { action: 'post', message: `${p.voucherType} ${p.reference?.number || ''} posted to Tally${parsed.altered && !parsed.created ? ' (updated the existing voucher)' : ''}`.replace('  ', ' '), count: 1, details: { posting: p._id, remoteId: p.remoteId, created: parsed.created, altered: parsed.altered } });
    return { status: 'posted' };
  }

  // Tally unreachable is not the voucher's fault: it doesn't use up a try.
  const unreachable = !response;
  const attempts = unreachable ? Math.max(0, p.attempts - 1) : p.attempts;
  const dead = !unreachable && attempts >= MAX_ATTEMPTS;
  const message = String(parsed.message || 'Tally refused the voucher').slice(0, 500);
  await TallyPosting.updateOne({ _id: p._id }, {
    $set: {
      status: dead ? 'dead' : 'failed',
      code: unreachable ? 'TALLY_UNREACHABLE' : 'TALLY_ERROR',
      lastError: message,
      attempts,
      nextAttemptAt: new Date(clock.now().getTime() + retryDelay(Math.max(1, attempts))),
    },
    $unset: { leasedUntil: 1 },
  });
  await connections.markFailure(conn, message);
  await connections.log(conn, { action: 'post', status: 'error', message: `${p.voucherType} ${p.reference?.number || ''}: ${message}${dead ? ' - gave up after 8 tries, needs a person' : ''}`, details: { posting: p._id, remoteId: p.remoteId, lineErrors: parsed.lineErrors } });
  return { status: dead ? 'dead' : 'failed', retryAt: dead ? null : new Date(clock.now().getTime() + retryDelay(Math.max(1, attempts))) };
}

// ------------------------------------------------------------------ screen

async function list(id, { status, page = 1, limit = 50 } = {}) {
  const conn = await connections.load(id, 'tally');
  // Keeps the screen current while the bridge is offline. collect() runs at
  // most every 15 seconds per connection, so the screen's polling is cheap;
  // no background job is needed (the bridge's lease also collects).
  if (conn.status !== 'disabled') await collect(conn);
  const filter = { connection: conn._id };
  if (status) filter.status = status;
  const [items, total, byStatus] = await Promise.all([
    TallyPosting.find(filter).sort({ occurredAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).select('-movements').populate('decidedBy', 'name').lean(),
    TallyPosting.countDocuments(filter),
    TallyPosting.aggregate([{ $match: { connection: conn._id } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);
  return { data: items, pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 }, counts: Object.fromEntries(byStatus.map((s) => [s._id, s.n])) };
}

async function loadPosting(conn, postingId) {
  if (!mongoose.isValidObjectId(postingId)) throw AppError.notFound('Posting');
  const p = await TallyPosting.findOne({ _id: postingId, connection: conn._id });
  if (!p) throw AppError.notFound('Posting');
  return p;
}

// The voucher exactly as it will be sent - handy when Tally refuses one.
async function preview(id, postingId) {
  const conn = await connections.load(id, 'tally');
  const p = await loadPosting(conn, postingId);
  const built = await buildXml(conn, p);
  const movements = await StockMovement.find({ _id: { $in: p.movements } }).populate('product', 'code name').populate('warehouse', 'code name').lean();
  return { posting: p.toObject(), xml: built.xml || null, blocked: built.blocked || null, movements };
}

async function retry(id, postingId, user) {
  const conn = await connections.load(id, 'tally');
  const p = await loadPosting(conn, postingId);
  if (!['failed', 'dead', 'skipped'].includes(p.status)) throw AppError.badRequest(`A ${p.status} posting cannot be retried`, 'INVALID_STATUS');
  const wasSkipped = p.status === 'skipped';
  if (wasSkipped && p.code === 'FROM_TALLY') throw AppError.badRequest('This stock count came from Tally; posting it back would count it twice', 'FROM_TALLY');
  p.status = 'pending';
  p.attempts = 0;
  p.nextAttemptAt = clock.now();
  p.code = undefined;
  p.lastError = undefined;
  p.skippedReason = undefined;
  p.decidedBy = user?._id;
  await p.save();
  await recheckBlocked(conn);
  await audit.record({ user, action: 'tally.posting.retry', entity: 'TallyPosting', entityId: p._id, summary: `Tally posting ${p.reference?.number || p.remoteId} queued again${wasSkipped ? ' (was skipped)' : ''}` });
  return p.toObject();
}

// "Don't post this one" - e.g. the accountant already entered it by hand.
async function skip(id, postingId, reason, user) {
  const conn = await connections.load(id, 'tally');
  const p = await loadPosting(conn, postingId);
  if (!['pending', 'blocked', 'failed', 'dead'].includes(p.status)) throw AppError.badRequest(`A ${p.status} posting cannot be skipped`, 'INVALID_STATUS');
  p.status = 'skipped';
  p.code = 'SKIPPED_BY_USER';
  p.skippedReason = reason;
  p.decidedBy = user?._id;
  await p.save();
  await audit.record({ user, action: 'tally.posting.skip', entity: 'TallyPosting', entityId: p._id, summary: `Tally posting ${p.reference?.number || p.remoteId} skipped: ${reason}` });
  await connections.log(conn, { action: 'post', status: 'warning', message: `${p.voucherType} ${p.reference?.number || ''} will not be posted: ${reason}`, user });
  return p.toObject();
}

async function collectNow(id) {
  const conn = await connections.load(id, 'tally');
  const out = await collect(conn, { force: true });
  await recheckBlocked(conn);
  return out;
}

module.exports = { FAMILY_OF, POSTABLE_TYPES, MAX_ATTEMPTS, LEASE_MS, collect, collectNow, recheckBlocked, buildXml, lease, result, list, preview, retry, skip };
