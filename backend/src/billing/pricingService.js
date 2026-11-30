// Prices a selection (a plan plus add-on modules, or pick-your-own modules;
// extra units; monthly or yearly), splits GST, and credits unused days on
// upgrades.
//
// Prices come from the price book (billing/priceBook.js): the version in
// force for anything bought now, or the version a subscription was bought
// under when working out what it includes. Every function takes the book as
// an optional last argument and defaults to the one in force.

const { CUSTOM_PLAN, LEGACY_PLAN_IDS, MAX_EXTRA_UNITS, GST_RATE } = require('../config/pricing');
const priceBook = require('./priceBook');
const AppError = require('../utils/AppError');

const DAY = 86400000;
const paise = (rupees) => Math.round(rupees * 100);

// Old ids (pro, custom) -> current ids. Anything else passes through unchanged.
const currentPlanId = (plan) => LEGACY_PLAN_IDS[plan] || plan;

// Messages a month StockFlow sends for the company (0 without the module).
function whatsappAllowance(modules, plan, book) {
  if (!modules.includes('whatsapp')) return 0;
  return plan?.whatsappMessagesPerMonth || book.modules.whatsapp?.includedMessagesPerMonth || 0;
}

const unitLine = (extraUnits, book) => ({
  label: `${extraUnits} extra business unit${extraUnits > 1 ? 's' : ''}`,
  monthly: extraUnits * book.extraUnitPrice,
});

// Turns what the customer picked into the concrete package: which modules,
// how many units, what it costs per month. Throws on anything nonsensical, so
// a price can never be computed for a selection we don't sell.
function resolveSelection({ plan: requested, modules = [], addOns = [], extraUnits = 0, cycle = 'monthly' }, book = priceBook.current()) {
  const plan = currentPlanId(requested);
  if (!['monthly', 'yearly'].includes(cycle)) throw AppError.badRequest('Billing cycle must be monthly or yearly', 'INVALID_SELECTION');
  if (!Number.isInteger(extraUnits) || extraUnits < 0 || extraUnits > MAX_EXTRA_UNITS) {
    throw AppError.badRequest(`Extra units must be between 0 and ${MAX_EXTRA_UNITS}`, 'INVALID_SELECTION');
  }
  const unknown = [...modules, ...addOns].filter((m) => !book.modules[m]);
  if (unknown.length) throw AppError.badRequest(`Unknown module: ${[...new Set(unknown)].join(', ')}`, 'INVALID_SELECTION');

  if (plan === CUSTOM_PLAN) {
    if (addOns.length) throw AppError.badRequest(`${book.custom.name} is pick-your-own: list the modules, not add-ons`, 'INVALID_SELECTION');
    // Inventory core is the base everything else stands on.
    const picked = book.moduleIds.filter((m) => m === 'inventory' || modules.includes(m));
    const lines = picked.map((m) => ({ label: book.modules[m].name, monthly: book.modules[m].price }));
    if (extraUnits) lines.push(unitLine(extraUnits, book));
    const units = 1 + extraUnits;
    return {
      plan: CUSTOM_PLAN, name: book.custom.name, cycle, extraUnits, addOns: [],
      modules: picked,
      units,
      users: null,
      invoicesPerMonth: null,
      warehouses: units * book.custom.warehousesPerUnit,
      connectors: book.custom.connectors,
      whatsappMessagesPerMonth: whatsappAllowance(picked, null, book),
      lines,
      monthly: lines.reduce((s, l) => s + l.monthly, 0),
      priceVersion: book.version,
    };
  }

  const def = book.plans[plan];
  if (!def) throw AppError.badRequest(`Unknown plan "${plan}"`, 'INVALID_SELECTION');
  if (plan === 'free' && extraUnits) throw AppError.badRequest('The free plan cannot add units', 'INVALID_SELECTION');
  const extra = [...new Set(addOns)];
  if (plan === 'free' && extra.length) throw AppError.badRequest('The free plan cannot have add-on modules', 'INVALID_SELECTION');
  // Never charge twice for the same module.
  const twice = extra.filter((m) => def.modules.includes(m));
  if (twice.length) {
    throw AppError.badRequest(
      `${twice.map((m) => book.modules[m].name).join(', ')} ${twice.length > 1 ? 'are' : 'is'} already part of the ${def.name} plan, so ${twice.length > 1 ? 'they are' : 'it is'} not charged again`,
      'ALREADY_INCLUDED',
      { modules: twice },
    );
  }

  const lines = [{ label: `${def.name} plan`, monthly: def.price }];
  const addOnIds = book.moduleIds.filter((m) => extra.includes(m));
  for (const m of addOnIds) lines.push({ label: `${book.modules[m].name} add-on`, monthly: book.modules[m].price });
  if (extraUnits) lines.push(unitLine(extraUnits, book));
  const modules_ = book.moduleIds.filter((m) => def.modules.includes(m) || addOnIds.includes(m));
  // Each extra unit brings the same number of warehouses per unit the plan has.
  const perUnit = Math.max(1, Math.floor(def.warehouses / def.units));
  return {
    plan, name: def.name, cycle, extraUnits, addOns: addOnIds,
    modules: modules_,
    units: def.units + extraUnits,
    users: def.users ?? null,
    invoicesPerMonth: def.invoicesPerMonth ?? null,
    warehouses: def.warehouses + extraUnits * perUnit,
    connectors: def.connectors,
    whatsappMessagesPerMonth: whatsappAllowance(modules_, def, book),
    lines,
    monthly: lines.reduce((s, l) => s + l.monthly, 0),
    priceVersion: book.version,
  };
}

// What the same modules would cost bought one by one - lets the UI say
// "Growth saves you ₹841 a month".
function alaCarteMonthly(resolved, book = priceBook.current()) {
  const modules = resolved.modules.reduce((s, m) => s + (book.modules[m]?.price || 0), 0);
  return modules + Math.max(0, resolved.units - 1) * book.extraUnitPrice;
}

function addPeriod(start, cycle) {
  const end = new Date(start);
  end.setMonth(end.getMonth() + (cycle === 'yearly' ? 12 : 1));
  return end;
}

function splitGst(taxable, customerState, sellerState) {
  const total = Math.round(taxable * GST_RATE);
  if (customerState && customerState === sellerState) {
    const cgst = Math.floor(total / 2);
    return { kind: 'CGST+SGST', cgst, sgst: total - cgst, igst: 0, total };
  }
  return { kind: 'IGST', cgst: 0, sgst: 0, igst: total, total };
}

// Credit for the unused part of the period the customer has already paid for.
function unusedCredit(subscription, now) {
  if (!subscription || subscription.status !== 'active' || !subscription.periodValue) return 0;
  const start = subscription.currentPeriodStart?.getTime();
  const end = subscription.currentPeriodEnd?.getTime();
  if (!start || !end || now.getTime() >= end) return 0;
  const remaining = (end - now.getTime()) / (end - start);
  return Math.round(subscription.periodValue * remaining);
}

// The selection as stored on a subscription or payment.
function selectionOf(resolved) {
  return {
    plan: resolved.plan,
    modules: resolved.plan === CUSTOM_PLAN ? resolved.modules : [],
    addOns: resolved.plan === CUSTOM_PLAN ? [] : resolved.addOns,
    extraUnits: resolved.extraUnits,
    cycle: resolved.cycle,
  };
}

// The full bill for a selection: line items for the period, credit, GST and
// the amount to collect. Everything in paise.
// `override` replaces the list-price lines with one agreed amount for the
// whole period (a contract or an accepted quote): { label, amount }.
function quote(selection, { tenant, now = new Date(), sellerState, book = priceBook.current(), override } = {}) {
  const resolved = resolveSelection(selection, book);
  const months = resolved.cycle === 'yearly' ? book.yearlyMonthsCharged : 1;
  const lines = override
    ? [{ label: override.label, amount: override.amount }]
    : resolved.lines.map((l) => ({
      label: resolved.cycle === 'yearly' ? `${l.label} · 12 months (pay for ${months})` : `${l.label} · 1 month`,
      amount: paise(l.monthly * months),
    }));
  const subtotal = lines.reduce((s, l) => s + l.amount, 0);
  const credit = Math.min(subtotal, unusedCredit(tenant?.subscription, now));
  const taxable = subtotal - credit;
  const gst = splitGst(taxable, tenant?.state, sellerState);

  return {
    selection: selectionOf(resolved),
    package: {
      name: resolved.name, modules: resolved.modules, addOns: resolved.addOns, units: resolved.units, users: resolved.users,
      invoicesPerMonth: resolved.invoicesPerMonth, warehouses: resolved.warehouses, connectors: resolved.connectors,
    },
    priceVersion: book.version,
    monthlyPrice: paise(resolved.monthly),
    alaCarteMonthly: paise(alaCarteMonthly(resolved, book)),
    lines,
    subtotal,
    credit,
    taxable,
    gst: { kind: gst.kind, cgst: gst.cgst, sgst: gst.sgst, igst: gst.igst },
    gstTotal: gst.total,
    total: taxable + gst.total,
    periodDays: Math.round((addPeriod(now, resolved.cycle) - now) / DAY),
  };
}

// List price of a selection for one billing period, in rupees (before GST).
function periodListPrice(selection, book = priceBook.current()) {
  const resolved = resolveSelection(selection, book);
  return resolved.monthly * (resolved.cycle === 'yearly' ? book.yearlyMonthsCharged : 1);
}

module.exports = {
  currentPlanId, resolveSelection, alaCarteMonthly, quote, addPeriod, splitGst, unusedCredit, paise, selectionOf, periodListPrice,
};
