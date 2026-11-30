// The price book in force, kept in memory (Stage 10).
//
// Prices are needed on every request (entitlements are worked out per
// request), so the published versions are loaded once and kept here. They are
// small, a handful of versions of a dozen lines each, and a published version
// never changes, so the only thing that can go stale is "is there a newer
// version". The API reloads after its own publish, and every instance checks
// the database again at most once a minute (refreshIfStale, called by the
// auth middleware and the server timer).
//
// Version 0 is the built-in list in config/pricing.js. It is used when the
// database has no published version yet (tests, a brand-new install before
// migration 0005 runs).

const pricing = require('../config/pricing');
const clock = require('../utils/clock');

const REFRESH_MS = 60 * 1000;

function compile(doc) {
  const modules = {};
  for (const m of doc.modules) modules[m.id] = { ...m };
  const plans = {};
  for (const p of doc.plans) plans[p.id] = { ...p, modules: [...(p.modules || [])], extras: [...(p.extras || [])] };
  return {
    version: doc.version,
    effectiveFrom: doc.effectiveFrom ? new Date(doc.effectiveFrom) : new Date(0),
    publishedAt: doc.publishedAt || null,
    // Fixed order (config), so screens and quotes list modules the same way.
    moduleIds: pricing.MODULE_IDS.filter((id) => modules[id]),
    modules,
    planIds: Object.keys(pricing.PLANS).filter((id) => plans[id]),
    plans,
    custom: {
      name: doc.custom?.name || pricing.CUSTOM_PLAN_NAME,
      warehousesPerUnit: doc.custom?.warehousesPerUnit ?? pricing.CUSTOM_LIMITS.warehousesPerUnit,
      connectors: doc.custom?.connectors ?? pricing.CUSTOM_LIMITS.connectors,
      available: doc.custom?.available !== false,
    },
    extraUnitPrice: doc.extraUnitPrice,
    yearlyMonthsCharged: doc.yearlyMonthsCharged,
  };
}

// The built-in list in the same shape a database version has.
function builtInDocument() {
  return {
    version: 0,
    effectiveFrom: new Date(0),
    modules: pricing.MODULE_IDS.map((id) => {
      const { name, price, summary, core, includedMessagesPerMonth } = pricing.MODULES[id];
      return { id, name, price, summary, core: Boolean(core), ...(includedMessagesPerMonth !== undefined && { includedMessagesPerMonth }) };
    }),
    plans: Object.entries(pricing.PLANS).map(([id, p]) => ({
      id,
      name: p.name,
      price: p.price,
      modules: [...p.modules],
      units: p.units,
      users: p.users ?? null,
      invoicesPerMonth: p.invoicesPerMonth ?? null,
      warehouses: p.warehouses,
      connectors: p.connectors,
      ...(p.whatsappMessagesPerMonth !== undefined && { whatsappMessagesPerMonth: p.whatsappMessagesPerMonth }),
      blurb: p.blurb,
      popular: Boolean(p.popular),
      extras: p.extras || [],
      available: true,
    })),
    custom: { name: pricing.CUSTOM_PLAN_NAME, ...pricing.CUSTOM_LIMITS, available: true },
    extraUnitPrice: pricing.EXTRA_UNIT_PRICE,
    yearlyMonthsCharged: pricing.YEARLY_MONTHS_CHARGED,
  };
}

const BUILT_IN = compile(builtInDocument());

let published = []; // compiled, sorted by effectiveFrom then version
let loadedAt = 0;
let loading = null;

function setPublished(docs) {
  published = docs
    .map(compile)
    .sort((a, b) => a.effectiveFrom - b.effectiveFrom || a.version - b.version);
  loadedAt = Date.now();
}

async function load() {
  // Required here, not at the top: models/index requires billing code in
  // some paths, and this module is loaded very early.
  const PriceBook = require('../models/PriceBook');
  loading = PriceBook.find({ status: 'published' }).lean()
    .then(setPublished)
    .finally(() => { loading = null; });
  return loading;
}

async function refreshIfStale(maxAgeMs = REFRESH_MS) {
  if (loading) return loading;
  if (Date.now() - loadedAt < maxAgeMs) return undefined;
  return load();
}

// The version that prices anything bought right now.
function current(now = clock.now()) {
  let pick = null;
  for (const b of published) if (b.effectiveFrom <= now) pick = b;
  return pick || BUILT_IN;
}

// The version a subscription was bought under. A missing version (older
// subscriptions, the demo data) means "the one in force".
function byVersion(version, now = clock.now()) {
  if (version === undefined || version === null) return current(now);
  if (version === 0) return BUILT_IN;
  return published.find((b) => b.version === version) || current(now);
}

// Published versions that start later (announced price changes).
function upcoming(now = clock.now()) {
  return published.filter((b) => b.effectiveFrom > now);
}

module.exports = { compile, builtInDocument, BUILT_IN, load, refreshIfStale, current, byVersion, upcoming, setPublished };
