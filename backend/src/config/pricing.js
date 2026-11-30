// The built-in price list. Since Stage 10 the prices customers pay come from
// the owner's price book in the database (billing/priceBook.js). This file is
// only the starting point: migration 0005 copies it in as price book
// version 1, and a database with no price book (tests, a brand-new install)
// uses it as version 0. Module and plan ids are fixed here because features
// check them in code.
//
// All prices are in rupees per month, before GST.

const MODULES = {
  inventory: {
    name: 'Inventory core',
    price: 599,
    core: true,
    summary: 'Business units, items, live stock per unit, adjustments, movement ledger, dashboard, stock valuation, users and audit log.',
  },
  purchasing: {
    name: 'Purchasing',
    price: 299,
    summary: 'Suppliers, purchase orders, goods receipts, pending and partial deliveries.',
  },
  sales: {
    name: 'Sales & invoicing',
    price: 399,
    summary: 'Customers, sales orders, dispatch with stock deduction, GST invoices and payment tracking.',
  },
  transfers: {
    name: 'Stock transfers',
    price: 249,
    summary: 'Dispatch and receive stock between your units, with in-transit tracking and audit trail.',
  },
  manufacturing: {
    name: 'Manufacturing',
    price: 999,
    summary: 'Bills of materials, production orders, material reservation, consumption and finished goods.',
  },
  reports: {
    name: 'Advanced reports',
    price: 299,
    summary: 'Movement, manufacturing, purchase and sales reports with charts and trends.',
  },
  // Stage 9. Sending material to outside processors and getting goods back.
  jobwork: {
    name: 'Job Work',
    price: 399,
    summary: 'Job workers, job work orders, delivery challans, partial receipts, returns, scrap, material reconciliation and costing.',
  },
  // Stage 8. The customer connects their own WhatsApp Business number and
  // pays Meta for each delivered message; the allowance only keeps one
  // company from flooding the shared queue.
  whatsapp: {
    name: 'WhatsApp automation',
    price: 499,
    includedMessagesPerMonth: 1000,
    summary: 'Dispatch notices and payment reminders to customers, and a daily low-stock summary to your team, on your own WhatsApp Business number.',
  },
};

const MODULE_IDS = Object.keys(MODULES);

// Inventory core includes one business unit; every further unit is extra.
const EXTRA_UNIT_PRICE = 699;

// Bundles are deliberately cheaper than buying the same modules one by one.
// `units` is how many business units the price includes; `users: null` means
// unlimited. `invoicesPerMonth` only applies to the free plan.
const PLANS = {
  free: {
    name: 'Free',
    price: 0,
    modules: ['inventory', 'purchasing', 'sales'],
    units: 1,
    users: 3,
    invoicesPerMonth: 100,
    warehouses: 2,
    connectors: 1,
    blurb: 'For a single shop or godown getting started.',
  },
  starter: {
    name: 'Starter',
    price: 1499,
    modules: ['inventory', 'purchasing', 'sales', 'transfers'],
    units: 2,
    users: null,
    warehouses: 6,
    connectors: 3,
    blurb: 'Traders and distributors with a second location.',
  },
  growth: {
    name: 'Growth',
    price: 3999,
    modules: MODULE_IDS,
    units: 5,
    users: null,
    warehouses: 20,
    connectors: 10,
    popular: true,
    blurb: 'Growing manufacturers: everything, across five units.',
  },
  // Was called "Pro" until Stage 1 (id `pro`); see LEGACY_PLAN_IDS.
  business: {
    name: 'Business',
    price: 7999,
    modules: MODULE_IDS,
    units: 10,
    users: null,
    warehouses: 50,
    connectors: 25,
    extras: ['Priority support (reply within 2 working hours)', 'Guided onboarding and data import'],
    whatsappMessagesPerMonth: 3000,
    blurb: 'Larger multi-unit businesses that want a hand.',
  },
};

module.exports = {
  MODULES,
  MODULE_IDS,
  PLANS,
  EXTRA_UNIT_PRICE,
  // Pick-your-own-modules package. Was "Custom" (id `custom`) until Stage 1.
  CUSTOM_PLAN: 'enterprise',
  CUSTOM_PLAN_NAME: 'Enterprise',
  // Limits of the pick-your-own plan (Stage 10). Warehouses grow with units;
  // the main warehouse of each unit counts. Job worker warehouses never count.
  CUSTOM_LIMITS: { warehousesPerUnit: 3, connectors: 5 },
  // Old plan ids still found in payment history and old browser tabs. They are
  // translated on the way in, so history stays exactly as it was billed.
  LEGACY_PLAN_IDS: { pro: 'business', custom: 'enterprise' },
  MAX_EXTRA_UNITS: 50,
  // Pay yearly, get two months free.
  YEARLY_MONTHS_CHARGED: 10,
  GST_RATE: 0.18,
  TRIAL_DAYS: 14,
  TRIAL_PLAN: 'growth',
  // After a paid period ends the account keeps working (with a banner) for this
  // long, then turns read-only until renewed. Data is never deleted.
  GRACE_DAYS: 7,
};
