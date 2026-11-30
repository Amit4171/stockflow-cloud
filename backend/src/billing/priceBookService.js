// The owner's price book screens (Stage 10): list versions, make a draft,
// edit it, see what would change, publish (now or from a future date),
// discard a draft. Published versions are never edited. See
// models/PriceBook.js.

const { PriceBook, Tenant } = require('../models');
const pricing = require('../config/pricing');
const AppError = require('../utils/AppError');
const clock = require('../utils/clock');
const { runAsSystem } = require('../security/tenantContext');
const priceBook = require('./priceBook');
const { evaluate } = require('./entitlementService');

const PLAN_IDS = Object.keys(pricing.PLANS);
const BACKDATE_TOLERANCE_MS = 60 * 1000;

const omit = (doc, keys) => Object.fromEntries(Object.entries(doc).filter(([k]) => !keys.includes(k)));
const strip = (doc) => omit(doc, ['_id', '__v', 'createdAt', 'updatedAt']);
// What a new draft copies: the prices and limits, not who published what when.
const NOT_COPIED = ['version', 'status', 'effectiveFrom', 'publishedAt', 'publishedBy', 'publishedByEmail', 'notes', 'createdBy', 'createdByEmail'];

// Everything a price book must satisfy before it can be saved.
function problemsOf(book) {
  const problems = [];
  const ids = (book.modules || []).map((m) => m.id);
  const missing = pricing.MODULE_IDS.filter((id) => !ids.includes(id));
  const unknown = ids.filter((id) => !pricing.MODULE_IDS.includes(id));
  if (missing.length) problems.push(`Modules missing: ${missing.join(', ')} (a module can be priced but not removed; features check it in code)`);
  if (unknown.length) problems.push(`Unknown modules: ${unknown.join(', ')}`);
  if (new Set(ids).size !== ids.length) problems.push('A module is listed twice');
  const inventory = (book.modules || []).find((m) => m.id === 'inventory');
  if (inventory && !inventory.core) problems.push('Inventory core must stay the core module');

  const planIds = (book.plans || []).map((p) => p.id);
  const missingPlans = PLAN_IDS.filter((id) => !planIds.includes(id));
  if (missingPlans.length) problems.push(`Plans missing: ${missingPlans.join(', ')} (hide a plan from new buyers with "available: false" instead)`);
  const unknownPlans = planIds.filter((id) => !PLAN_IDS.includes(id));
  if (unknownPlans.length) problems.push(`Unknown plans: ${unknownPlans.join(', ')}`);
  for (const p of book.plans || []) {
    const name = p.name || p.id;
    if (p.id === 'free' && p.price !== 0) problems.push('The Free plan must cost 0');
    if (!(p.modules || []).includes('inventory')) problems.push(`${name}: every plan includes Inventory core`);
    const bad = (p.modules || []).filter((m) => !pricing.MODULE_IDS.includes(m));
    if (bad.length) problems.push(`${name}: unknown modules ${bad.join(', ')}`);
    if (p.warehouses < p.units) problems.push(`${name}: warehouses (${p.warehouses}) must be at least the number of units (${p.units}); every unit has a main warehouse`);
  }
  return problems;
}

function assertValid(book) {
  const problems = problemsOf(book);
  if (problems.length) throw AppError.badRequest(`The price book has problems: ${problems.join('; ')}`, 'INVALID_PRICE_BOOK', { problems });
}

// Differences between two compiled books, for "what would change".
function changesBetween(from, to) {
  const out = [];
  for (const id of pricing.MODULE_IDS) {
    const a = from.modules[id];
    const b = to.modules[id];
    if (a && b && a.price !== b.price) out.push({ kind: 'module', id, name: b.name, field: 'price', from: a.price, to: b.price });
  }
  for (const id of PLAN_IDS) {
    const a = from.plans[id];
    const b = to.plans[id];
    if (!a || !b) continue;
    for (const field of ['price', 'units', 'users', 'invoicesPerMonth', 'warehouses', 'connectors', 'whatsappMessagesPerMonth', 'available']) {
      const x = a[field] ?? null;
      const y = b[field] ?? null;
      if (x !== y) out.push({ kind: 'plan', id, name: b.name, field, from: x, to: y });
    }
    const added = b.modules.filter((m) => !a.modules.includes(m));
    const removed = a.modules.filter((m) => !b.modules.includes(m));
    if (added.length || removed.length) out.push({ kind: 'plan', id, name: b.name, field: 'modules', added, removed });
  }
  if (from.extraUnitPrice !== to.extraUnitPrice) out.push({ kind: 'extraUnit', field: 'price', from: from.extraUnitPrice, to: to.extraUnitPrice });
  if (from.yearlyMonthsCharged !== to.yearlyMonthsCharged) out.push({ kind: 'yearly', field: 'monthsCharged', from: from.yearlyMonthsCharged, to: to.yearlyMonthsCharged });
  for (const field of ['warehousesPerUnit', 'connectors']) {
    if (from.custom[field] !== to.custom[field]) out.push({ kind: 'custom', field, from: from.custom[field], to: to.custom[field] });
  }
  return out;
}

// Paying companies per plan: they move to the new prices at their next
// renewal. Trials and free companies follow the version in force at once.
async function subscribersByPlan() {
  return runAsSystem(async () => {
    const tenants = await Tenant.find({ internal: { $ne: true } }).select('subscription contract active').lean();
    const out = { renewing: {}, trialing: 0, free: 0, onContractPrice: 0 };
    for (const t of tenants) {
      const e = evaluate(t);
      if (e.state === 'trialing') out.trialing += 1;
      else if (e.state === 'free') out.free += 1;
      else if (['active', 'past_due'].includes(e.state)) {
        if (e.contract?.periodPrice !== null && e.contract?.periodPrice !== undefined) out.onContractPrice += 1;
        else out.renewing[e.plan] = (out.renewing[e.plan] || 0) + 1;
      }
    }
    return out;
  });
}

async function list() {
  const rows = await PriceBook.find({}).sort({ version: -1 }).select('version status effectiveFrom publishedAt publishedByEmail createdByEmail notes updatedAt').lean();
  const current = priceBook.current();
  return {
    current: current.version,
    upcoming: priceBook.upcoming().map((b) => ({ version: b.version, effectiveFrom: b.effectiveFrom })),
    builtIn: current.version === 0,
    versions: rows.map((r) => ({ ...r, inForce: r.version === current.version })),
  };
}

async function get(version) {
  if (version === 0) {
    return { ...priceBook.builtInDocument(), status: 'published', builtIn: true, changes: [], subscribers: await subscribersByPlan() };
  }
  const doc = await PriceBook.findOne({ version }).lean();
  if (!doc) throw AppError.notFound('Price book version');
  const current = priceBook.current();
  return {
    ...doc,
    inForce: doc.version === current.version,
    // Against the version in force, so a draft shows what publishing changes.
    changes: doc.version === current.version ? [] : changesBetween(current, priceBook.compile(doc)),
    subscribers: await subscribersByPlan(),
  };
}

async function createDraft({ from, notes } = {}, owner) {
  if (await PriceBook.exists({ status: 'draft' })) {
    throw AppError.conflict('There is already a draft. Edit or discard it first.', 'DRAFT_EXISTS');
  }
  let base;
  if (from === undefined || from === null) {
    const current = priceBook.current();
    base = current.version === 0 ? priceBook.builtInDocument() : await PriceBook.findOne({ version: current.version }).lean();
  } else if (from === 0) base = priceBook.builtInDocument();
  else base = await PriceBook.findOne({ version: from }).lean();
  if (!base) throw AppError.notFound('Price book version');

  const last = await PriceBook.findOne({}).sort({ version: -1 }).select('version').lean();
  const content = omit(strip(base), NOT_COPIED);
  const doc = await PriceBook.create({
    ...content,
    version: (last?.version || 0) + 1,
    status: 'draft',
    notes: notes || `Copy of version ${base.version}`,
    createdBy: owner?._id,
    createdByEmail: owner?.email,
  });
  return get(doc.version);
}

async function updateDraft(version, data, owner) {
  const doc = await PriceBook.findOne({ version });
  if (!doc) throw AppError.notFound('Price book version');
  if (doc.status !== 'draft') throw AppError.badRequest(`Version ${version} is published and can no longer change. Make a new draft.`, 'PUBLISHED');
  for (const key of ['modules', 'plans', 'custom', 'extraUnitPrice', 'yearlyMonthsCharged', 'notes']) {
    if (data[key] !== undefined) doc.set(key, data[key]);
  }
  assertValid(doc.toObject());
  doc.createdBy = doc.createdBy || owner?._id;
  await doc.save();
  return get(version);
}

async function publish(version, { effectiveFrom } = {}, owner) {
  const now = clock.now();
  const when = effectiveFrom ? new Date(effectiveFrom) : now;
  if (when.getTime() < now.getTime() - BACKDATE_TOLERANCE_MS) {
    throw AppError.badRequest('Prices cannot start in the past; pick now or a later date', 'BACKDATED');
  }
  const doc = await PriceBook.findOne({ version });
  if (!doc) throw AppError.notFound('Price book version');
  if (doc.status !== 'draft') throw AppError.badRequest(`Version ${version} is already published`, 'PUBLISHED');
  assertValid(doc.toObject());
  const before = priceBook.current();
  const updated = await PriceBook.findOneAndUpdate(
    { _id: doc._id, status: 'draft' },
    { $set: { status: 'published', effectiveFrom: when, publishedAt: now, publishedBy: owner?._id, publishedByEmail: owner?.email } },
    { new: true },
  );
  if (!updated) throw AppError.conflict('This version was published or discarded meanwhile', 'PUBLISHED');
  await priceBook.load();
  return { ...(await get(version)), changes: changesBetween(before, priceBook.compile(updated.toObject())) };
}

async function discard(version) {
  const res = await PriceBook.deleteOne({ version, status: 'draft' });
  if (!res.deletedCount) throw AppError.badRequest('Only a draft can be discarded', 'PUBLISHED');
  return { discarded: version };
}

module.exports = { problemsOf, changesBetween, list, get, createDraft, updateDraft, publish, discard, subscribersByPlan };
