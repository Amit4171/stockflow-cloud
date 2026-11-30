// Input rules for integrations: Tally connections and the Tally Bridge API.

const { z, objectId, pagination, optionalText, dateString } = require('./common');
const { POSTING_STATUSES } = require('../models/TallyPosting');
const { MODES, PROVIDERS } = require('../models/IntegrationConnection');
const { INBOX_STATUSES } = require('../models/WebhookInbox');
const { EVENTS: SIMULATED_EVENTS } = require('../integrations/core/simulator');
const { EVENTS: WA_SIMULATED_EVENTS } = require('../integrations/whatsapp/simulator');
const { MESSAGE_STATUSES, PURPOSES } = require('../models/WhatsAppMessage');

const connectionName = z.string().trim().min(1, 'Give the connection a name').max(80);
const account = z.string().trim().max(160);
// Settings are checked against the connector's own field list in
// integrationService.cleanSettings; here only the outer shape.
const settings = z.record(z.string().max(60), z.unknown()).refine((o) => Object.keys(o).length <= 40, 'Too many settings');

const name = z.string().trim().min(1).max(200);
const families = ['purchase', 'sale', 'sales_return', 'adjustment', 'production', 'godown_transfer', 'unit_transfer'];
const tallyName = z.string().trim().min(1).max(120);

module.exports = {
  // ---- Integration Control Centre (API connectors) ----
  connectionCreate: z.object({
    provider: z.enum(PROVIDERS),
    name: connectionName,
    units: z.array(objectId).min(1, 'Pick at least one business unit').max(20),
    mode: z.enum(MODES).optional(),
    account: account.optional(),
    settings: settings.optional(),
  }),
  connectionUpdate: z.object({
    name: connectionName.optional(),
    units: z.array(objectId).min(1).max(20).optional(),
    mode: z.enum(MODES).optional(),
    account: account.optional(),
    settings: settings.optional(),
    enabled: z.boolean().optional(),
  }),
  // key -> new value; '' removes it. Values never come back.
  credentials: z.object({
    values: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,40}$/, 'Unknown credential'), z.string().max(4000))
      .refine((o) => Object.keys(o).length >= 1 && Object.keys(o).length <= 20, 'Send at least one credential'),
  }),
  syncRun: z.object({ task: z.enum(['test', 'items', 'stock_push', 'orders']), force: z.boolean().optional() }),
  simulate: z.object({ event: z.enum(SIMULATED_EVENTS) }),
  itemQuery: z.object({ ...pagination, unit: objectId.optional(), search: optionalText(100), status: z.enum(['mapped', 'unmapped']).optional() }),
  externalQuery: z.object({ search: optionalText(100), limit: z.coerce.number().int().min(1).max(100).optional() }),
  itemLink: z.object({ product: objectId, externalId: z.string().trim().max(200).nullable().optional(), allowUnitDifference: z.boolean().optional() }),
  webhookQuery: z.object({ ...pagination, status: z.enum(INBOX_STATUSES).optional() }),
  webhookParams: z.object({ id: objectId, inboxId: objectId }),

  // ---- WhatsApp (Stage 8) ----
  waMessageQuery: z.object({ ...pagination, status: z.enum(MESSAGE_STATUSES).optional(), purpose: z.enum(PURPOSES).optional(), search: optionalText(60) }),
  waMessageParams: z.object({ id: objectId, messageId: objectId }),
  waSend: z.object({
    template: z.string().trim().min(1, 'Pick a template').max(512),
    language: z.string().trim().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, 'Language codes look like en, en_US or hi').optional(),
    variables: z.array(z.string().trim().min(1, 'Fill in every value').max(1024).refine((s) => !/[\n\t]| {5,}/.test(s), 'WhatsApp does not allow new lines, tabs or long runs of spaces in a value')).max(20).optional(),
    customer: objectId.optional(),
    supplier: objectId.optional(),
    to: z.string().trim().max(30).optional(),
  }).refine((b) => [b.customer, b.supplier, b.to].filter(Boolean).length === 1, 'Send to one customer, one supplier or one number'),
  waSimulate: z.object({ event: z.enum(WA_SIMULATED_EVENTS) }),

  tallyCreate: z.object({
    name: z.string().trim().min(1, 'Give the connection a name').max(80),
    units: z.array(objectId).min(1, 'Pick at least one business unit').max(20),
  }),
  tallyUpdate: z.object({
    name: z.string().trim().min(1).max(80).optional(),
    units: z.array(objectId).min(1).max(20).optional(),
    company: z.string().trim().max(160).optional(),
    voucherTypes: z.partialRecord(z.enum(families), tallyName).optional(),
    // warehouse id -> Tally godown name ('' removes)
    godowns: z.record(objectId, z.string().trim().max(120)).optional(),
    defaultGodown: z.string().trim().max(120).optional(),
    postingEnabled: z.boolean().optional(),
    postFrom: dateString.optional(),
    enabled: z.boolean().optional(),
  }),
  tallyCommand: z.object({ command: z.enum(['sync_masters', 'read_stock', 'test_tally']) }),
  tallyItemQuery: z.object({ ...pagination, unit: objectId.optional(), search: optionalText(100), status: z.enum(['mapped', 'unmapped']).optional() }),
  tallyExternalQuery: z.object({ search: optionalText(100), limit: z.coerce.number().int().min(1).max(100).optional() }),
  tallyLink: z.object({ product: objectId, externalId: z.string().trim().max(200).nullable().optional(), allowUnitDifference: z.boolean().optional() }),
  tallyStockCount: z.object({ warehouse: objectId, onlyDifferent: z.boolean().optional() }),
  postingQuery: z.object({ ...pagination, status: z.enum(POSTING_STATUSES).optional() }),
  postingParams: z.object({ id: objectId, postingId: objectId }),
  postingSkip: z.object({ reason: z.string().trim().min(3, 'Say why it should not be posted').max(200) }),
  logQuery: z.object({ ...pagination, status: z.enum(['ok', 'warning', 'error']).optional() }),

  // ---- what the Tally Bridge sends ----
  bridgePair: z.object({
    code: z.string().trim().min(8).max(12),
    machineName: optionalText(100),
    bridgeVersion: optionalText(40),
  }),
  bridgeHeartbeat: z.object({
    tallyReachable: z.boolean(),
    tallyProduct: optionalText(80),
    tallyVersion: optionalText(80),
    bridgeVersion: optionalText(40),
    machineName: optionalText(100),
    companies: z.array(z.string().trim().max(160)).max(50).optional(),
    error: optionalText(500),
  }),
  bridgeMasters: z.object({
    company: z.string().trim().max(160).optional(),
    items: z.array(z.object({ name, group: optionalText(120), baseUnit: optionalText(30) })).max(50000),
    godowns: z.array(z.string().trim().max(120)).max(2000).default([]),
  }),
  bridgeStock: z.object({
    company: z.string().trim().max(160).optional(),
    readAt: dateString.optional(),
    items: z.array(z.object({ name, quantity: z.number().finite(), rate: z.number().finite().optional(), baseUnit: optionalText(30) })).max(50000),
  }),
  bridgeLease: z.object({ limit: z.coerce.number().int().min(1).max(50).optional() }),
  bridgeResult: z.object({
    response: z.string().max(200000).optional(),
    error: optionalText(500),
  }).refine((b) => b.response || b.error, 'Send Tally\'s response or the error'),
  bridgeLog: z.object({ level: z.enum(['info', 'warning', 'error']), message: z.string().trim().min(1).max(500) }),
};
