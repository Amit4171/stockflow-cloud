// Input rules for billing and the platform owner's actions.

const { z, objectId, booleanish, pagination, optionalText } = require('./common');
const { QUOTE_STATUSES } = require('../models/Quote');
const { register } = require('./authValidators');
const { MODULE_IDS, PLANS, CUSTOM_PLAN, LEGACY_PLAN_IDS, MAX_EXTRA_UNITS } = require('../config/pricing');

// Note there is no price anywhere in here. The browser says *what* it wants;
// the server decides what that costs.
const selection = z.object({
  // Old ids are accepted and translated, so a browser tab opened before the
  // rename still works.
  plan: z.enum([...Object.keys(PLANS), CUSTOM_PLAN, ...Object.keys(LEGACY_PLAN_IDS)]).transform((p) => LEGACY_PLAN_IDS[p] || p),
  modules: z.array(z.enum(MODULE_IDS)).max(MODULE_IDS.length).optional().default([]),
  // Stage 10: modules on top of a standard plan. One already in the plan is
  // refused by the pricing service (ALREADY_INCLUDED), never charged twice.
  addOns: z.array(z.enum(MODULE_IDS)).max(MODULE_IDS.length).optional().default([]),
  extraUnits: z.coerce.number().int().min(0).max(MAX_EXTRA_UNITS).optional().default(0),
  cycle: z.enum(['monthly', 'yearly']).optional().default('monthly'),
});

const withSelection = z.object({ selection });

const verify = z.object({
  orderId: z.string().min(6).max(64),
  paymentId: z.string().min(6).max(64),
  signature: z.string().min(16).max(128),
});

const mockPay = z.object({ orderId: z.string().min(6).max(64) });

const offlinePayment = z.object({
  selection,
  method: z.enum(['bank_transfer', 'upi', 'cheque', 'cash']),
  reference: z.string().trim().min(3, 'Enter the UTR / cheque number').max(60),
});

const extendTrial = z.object({ days: z.coerce.number().int().min(1).max(60) });
const setActive = z.object({ active: z.boolean() });

// Owner sets up a customer: the sign-up fields, plus a phone number for
// follow-up calls and whether to email the login to them straight away.
const createCompany = register.extend({
  contactPhone: z.string().trim().regex(/^[+\d][\d\s-]{6,18}$/, 'Phone number looks wrong').optional().or(z.literal('').transform(() => undefined)),
  sendLogin: z.boolean().optional().default(false),
});

const testEmail = z.object({ to: z.email('Enter a valid email') });

const platformAuditQuery = z.object({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  tenant: objectId.optional(),
  action: z.string().max(60).optional(),
});

// ---- Stage 10: quotes, price book, contracts ---------------------------------

const LIMIT_KEYS = ['units', 'users', 'warehouses', 'connectors', 'invoicesPerMonth', 'whatsappMessagesPerMonth'];
const count = z.coerce.number().int();
// What the customer asks for: positive numbers only.
const wantedLimits = z.object(Object.fromEntries(['users', 'warehouses', 'connectors', 'whatsappMessagesPerMonth'].map((k) => [k, count.min(1).max(100000).optional()])));
// What the owner sets: a number, or -1 for unlimited.
const ownerLimits = z.object(Object.fromEntries(LIMIT_KEYS.map((k) => [k, count.min(-1).max(1000000).optional()])));
const ownerLimitsNullable = z.object(Object.fromEntries(LIMIT_KEYS.map((k) => [k, count.min(-1).max(1000000).nullable().optional()])));
const rupees = z.coerce.number().min(0).max(10000000);

const quoteRequest = z.object({
  modules: z.array(z.enum(MODULE_IDS)).max(MODULE_IDS.length).optional().default([]),
  extraUnits: z.coerce.number().int().min(0).max(MAX_EXTRA_UNITS).optional(),
  limits: wantedLimits.optional(),
  cycle: z.enum(['monthly', 'yearly']).optional(),
  message: optionalText(1000),
});
const quoteDecline = z.object({ reason: optionalText(500) });
const quoteOffer = z.object({
  selection,
  limits: ownerLimits.optional(),
  periodPrice: rupees,
  validDays: z.coerce.number().int().min(1).max(90).optional(),
  contractMonths: z.coerce.number().int().min(1).max(60).optional(),
  note: optionalText(1000),
});
const quoteClose = z.object({ reason: z.string().trim().min(3, 'Give a short reason').max(500) });
const quotePayment = offlinePayment.omit({ selection: true });
const quoteActivate = z.object({ note: z.string().trim().min(5, 'Say why it is activated without a payment').max(500) });
const quoteListQuery = z.object({ status: z.enum([...QUOTE_STATUSES, 'open']).optional(), tenant: objectId.optional() });
const ownQuotesQuery = z.object({ open: booleanish.optional() });

const priceModule = z.object({
  id: z.enum(MODULE_IDS),
  name: z.string().trim().min(2).max(60),
  price: rupees,
  summary: optionalText(300),
  core: z.boolean().optional(),
  includedMessagesPerMonth: count.min(0).max(1000000).optional(),
});
const pricePlan = z.object({
  id: z.enum(Object.keys(PLANS)),
  name: z.string().trim().min(2).max(40),
  price: rupees,
  modules: z.array(z.enum(MODULE_IDS)).min(1).max(MODULE_IDS.length),
  units: count.min(1).max(1000),
  users: count.min(1).max(100000).nullable().optional(),
  invoicesPerMonth: count.min(1).max(1000000).nullable().optional(),
  warehouses: count.min(1).max(10000),
  connectors: count.min(0).max(1000),
  whatsappMessagesPerMonth: count.min(0).max(1000000).optional(),
  blurb: optionalText(200),
  popular: z.boolean().optional(),
  extras: z.array(z.string().trim().min(1).max(120)).max(10).optional(),
  available: z.boolean().optional(),
});
const priceBookFields = {
  modules: z.array(priceModule).max(MODULE_IDS.length).optional(),
  plans: z.array(pricePlan).max(Object.keys(PLANS).length).optional(),
  custom: z.object({
    name: z.string().trim().min(2).max(40),
    warehousesPerUnit: count.min(1).max(100),
    connectors: count.min(0).max(1000),
    available: z.boolean().optional(),
  }).optional(),
  extraUnitPrice: rupees.optional(),
  yearlyMonthsCharged: count.min(1).max(12).optional(),
  notes: optionalText(500),
};
const priceBookDraft = z.object({ from: count.min(0).optional(), notes: optionalText(500) });
const priceBookUpdate = z.object(priceBookFields);
const priceBookPublish = z.object({ effectiveFrom: z.coerce.date().optional() });
const versionParam = z.object({ version: count.min(0) });

const contractUpdate = z.object({
  number: z.string().trim().max(40).nullable().optional(),
  periodPrice: rupees.nullable().optional(),
  cycle: z.enum(['monthly', 'yearly']).nullable().optional(),
  modules: z.array(z.enum(MODULE_IDS)).max(MODULE_IDS.length).optional(),
  limits: ownerLimitsNullable.optional(),
  startsAt: z.coerce.date().nullable().optional(),
  endsAt: z.coerce.date().nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  reason: optionalText(300),
  allowBelowUsage: z.boolean().optional(),
});
const contractEnd = z.object({ reason: optionalText(300) });
const historyQuery = z.object({ ...pagination });

module.exports = {
  quoteRequest, quoteDecline, quoteOffer, quoteClose, quotePayment, quoteActivate, quoteListQuery, ownQuotesQuery,
  priceBookDraft, priceBookUpdate, priceBookPublish, versionParam, contractUpdate, contractEnd, historyQuery,
  platformAuditQuery, selection, withSelection, verify, mockPay, offlinePayment, extendTrial, setActive, createCompany, testEmail, objectId };
