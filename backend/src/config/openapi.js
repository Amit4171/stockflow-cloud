// Hand-maintained OpenAPI document. Kept compact on purpose: one helper builds
// each operation so the spec stays readable next to routes/index.js.

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
const unitQuery = { name: 'unit', in: 'query', schema: { type: 'string' }, description: 'Business unit id' };
const pageQuery = [
  { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1 } },
  { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
];

function op(tag, summary, { body, params = [], ok = 200, auth = true, description } = {}) {
  const operation = {
    tags: [tag],
    summary,
    ...(description && { description }),
    parameters: params,
    responses: {
      [ok]: { description: 'Success' },
      400: { description: 'Validation or business rule error', content: { 'application/json': { schema: ref('Error') } } },
      ...(auth && { 401: { description: 'Not signed in' }, 403: { description: 'Role or unit access denied' } }),
      402: { description: 'Plan does not cover this: PLAN_REQUIRED, LIMIT_REACHED or SUBSCRIPTION_INACTIVE', content: { 'application/json': { schema: ref('Error') } } },
      409: { description: 'Conflict (insufficient stock, duplicate code, ...)' },
    },
  };
  if (body) operation.requestBody = { required: true, content: { 'application/json': { schema: body } } };
  if (!auth) operation.security = [];
  return operation;
}

const line = (extra = {}) => ({
  type: 'object',
  required: ['product', 'quantity'],
  properties: { product: { type: 'string' }, quantity: { type: 'number', example: 10 }, ...extra },
});

const obj = (required, properties) => ({ type: 'object', required, properties });
// WhatsApp consent on customers and suppliers (also accepted by PATCH).
const whatsappContact = {
  whatsappNumber: { type: 'string', nullable: true, example: '+91 98765 43210', description: 'With country code; a 10-digit Indian mobile without it is accepted. Stored as digits (919876543210). Changing it clears the opt-in' },
  whatsappOptIn: { type: 'boolean', description: 'The contact agreed to WhatsApp messages. Needs a number; who recorded it and when is kept, and audited' },
  whatsappOptInSource: { type: 'string', enum: ['verbal', 'written', 'website', 'whatsapp', 'other'] },
};
const waMessageParams = [idParam, { name: 'messageId', in: 'path', required: true, schema: { type: 'string' } }];
// Stage 9.
const brandQuery = { name: 'brand', in: 'query', schema: { type: 'string' }, description: 'Brand id: only that brand\'s units (that you can see)' };
const reportParams = [unitQuery, brandQuery];
const brandBody = { name: { type: 'string', example: 'Nova Hardware' }, legalName: { type: 'string', example: 'Nova Hardware Pvt Ltd' }, gstin: { type: 'string', example: '29AABCN1234M1Z2', description: 'Empty string clears it' }, description: { type: 'string' }, active: { type: 'boolean' } };
const jwLines = { type: 'array', items: line() };
// Stage 10
const selectionBody = obj(['plan'], {
  plan: { type: 'string', enum: ['free', 'starter', 'growth', 'business', 'enterprise'], description: 'Old ids pro and custom are still accepted and mean business and enterprise' },
  modules: { type: 'array', items: { type: 'string' }, description: 'Enterprise (pick-your-own) only' },
  addOns: { type: 'array', items: { type: 'string' }, description: 'Modules on top of a standard plan. One already in the plan is refused (400 ALREADY_INCLUDED), never charged twice' },
  extraUnits: { type: 'integer' },
  cycle: { type: 'string', enum: ['monthly', 'yearly'] },
});
const limitProps = (desc) => Object.fromEntries(['units', 'users', 'warehouses', 'connectors', 'invoicesPerMonth', 'whatsappMessagesPerMonth'].map((k) => [k, { type: 'integer', description: desc }]));
const offerBody = obj(['selection', 'periodPrice'], {
  selection: selectionBody,
  limits: { type: 'object', properties: limitProps('Replaces the plan limit; -1 = unlimited') },
  periodPrice: { type: 'number', example: 3499, description: 'Rupees before GST for one billing period (a month, or a year when cycle is yearly)' },
  validDays: { type: 'integer', example: 14, description: '1-90, default 14' },
  contractMonths: { type: 'integer', example: 12, description: 'How long the agreed price and limits run once activated; none = until changed' },
  note: { type: 'string' },
});
const versionParamDoc = { name: 'version', in: 'path', required: true, schema: { type: 'integer' }, description: '0 is the built-in list (read-only)' };

module.exports = {
  openapi: '3.0.3',
  info: {
    title: 'StockFlow API',
    version: '0.1.0',
    description:
      'Multi-unit inventory and manufacturing management. Every stock balance is scoped to a business unit; ' +
      'stock-changing operations run inside MongoDB transactions.',
  },
  servers: [{ url: '/api' }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      accessToken: { type: 'apiKey', in: 'header', name: 'X-Access-Token', description: 'Same JWT, for clients behind proxies that strip Authorization' },
      bridgeToken: { type: 'apiKey', in: 'header', name: 'Authorization', description: 'Tally Bridge only: "Bridge sfb_..." - the token the bridge got when it paired' },
    },
    schemas: {
      Error: obj(['error'], {
        error: obj(['code', 'message'], { code: { type: 'string', example: 'INSUFFICIENT_STOCK' }, message: { type: 'string' }, details: {} }),
      }),
    },
  },
  security: [{ bearerAuth: [] }],
  paths: {
    '/auth/register': { post: op('Auth', 'Sign up a new company (14-day Growth trial); the person becomes its admin', { auth: false, ok: 201, body: obj(['name', 'email', 'password'], { companyName: { type: 'string' }, state: { type: 'string', example: 'KA' }, gstin: { type: 'string' }, name: { type: 'string' }, email: { type: 'string' }, password: { type: 'string', minLength: 8 } }) }) },
    '/auth/logout': { post: op('Auth', 'End the browser session: clears the sf_session cookie. API tokens stay valid until they expire', { auth: false }) },
    '/auth/login': { post: op('Auth', 'Sign in. Returns a JWT for API clients and sets the HttpOnly sf_session cookie for the web app', { auth: false, body: obj(['email', 'password'], { email: { type: 'string', example: 'admin@stockflow.dev' }, password: { type: 'string', example: 'Admin@123' } }) }) },
    '/auth/me': { get: op('Auth', 'Current user, accessible units, company and live subscription (state, modules, limits)') },
    '/auth/change-password': { post: op('Auth', 'Change your own password. Returns a new token; older tokens stop working', { body: obj(['currentPassword', 'newPassword'], { currentPassword: { type: 'string' }, newPassword: { type: 'string', minLength: 8 } }) }) },
    '/auth/forgot-password': { post: op('Auth', 'Email a one-time reset link. Same answer whether or not the email exists', { auth: false, body: obj(['email'], { email: { type: 'string', format: 'email' } }) }) },
    '/auth/reset-password': { post: op('Auth', 'Set a new password with the token from the reset email', { auth: false, body: obj(['token', 'password'], { token: { type: 'string' }, password: { type: 'string', minLength: 8 } }) }) },

    '/units': {
      get: op('Units', 'List business units visible to the user', { params: [{ name: 'directory', in: 'query', schema: { type: 'boolean' }, description: 'All active units (code and name only), e.g. for choosing a transfer destination' }] }),
      post: op('Units', 'Create a business unit (admin)', { ok: 201, body: obj(['code', 'name'], { code: { type: 'string', example: 'U3' }, name: { type: 'string' }, type: { type: 'string', enum: ['trading', 'manufacturing', 'mixed'] }, brand: { type: 'string', description: 'Brand id (optional)' } }) }),
    },
    '/health': { get: op('System', 'Liveness check: { status: "ok", time }', { auth: false }) },
    '/units/{id}/members': { get: op('Units', 'People who work in this unit (admin)', { params: [idParam] }) },
    '/units/{id}': { get: op('Units', 'Get a unit', { params: [idParam] }), patch: op('Units', 'Update a unit (code is immutable; brand: null takes it out of its brand)', { params: [idParam], body: { type: 'object' } }) },

    '/brands': {
      get: op('Brands', 'Brands with unit, SKU and user counts (everyone)', { params: [{ name: 'includeInactive', in: 'query', schema: { type: 'boolean' } }] }),
      post: op('Brands', 'Create a brand (admin)', { ok: 201, body: obj(['code', 'name'], { code: { type: 'string', example: 'NOVA' }, ...brandBody }) }),
    },
    '/brands/overview': { get: op('Brands', 'Owner\'s view: per brand (and "no brand") stock value, low stock, 30-day sales, open orders and job work, counting only units you can see') },
    '/brands/{id}': {
      get: op('Brands', 'A brand with its units and the people given it (admin)', { params: [idParam] }),
      patch: op('Brands', 'Edit or switch off a brand (admin; the code is fixed). Switching off removes the access it gave people', { params: [idParam], body: obj([], brandBody) }),
    },

    '/users': {
      get: op('Users', 'List users (admin)', { params: pageQuery }),
      post: op('Users', 'Create a user with role and units (admin)', { ok: 201, body: obj(['name', 'email', 'password', 'role'], { name: { type: 'string' }, email: { type: 'string' }, password: { type: 'string' }, role: { type: 'string' }, units: { type: 'array', items: { type: 'string' } } }) }),
    },
    '/users/{id}': { patch: op('Users', 'Change role, units or status (admin)', { params: [idParam], body: { type: 'object' } }) },

    '/products': {
      get: op('Products', 'List items', { params: [unitQuery, { name: 'type', in: 'query', schema: { type: 'string' } }, { name: 'search', in: 'query', schema: { type: 'string' } }, ...pageQuery] }),
      post: op('Products', 'Create an item; code is generated per unit (e.g. U2-F001)', {
        ok: 201,
        body: obj(['unit', 'name', 'type'], {
          unit: { type: 'string' }, name: { type: 'string', example: 'Premium Faucet' }, type: { type: 'string', enum: ['raw_material', 'component', 'finished_good'] },
          codePrefix: { type: 'string', example: 'F' }, catalogKey: { type: 'string', example: 'PREMIUM-FAUCET' }, uom: { type: 'string' },
          costPrice: { type: 'number' }, sellingPrice: { type: 'number' }, reorderLevel: { type: 'number' },
        }),
      }),
    },
    '/products/{id}': { get: op('Products', 'Get an item with its stock row', { params: [idParam] }), patch: op('Products', 'Update an item (unit, code, type are immutable)', { params: [idParam], body: { type: 'object' } }) },
    '/products/{id}/equivalents': { get: op('Products', 'Same catalog item in other units', { params: [idParam] }) },

    '/inventory': { get: op('Inventory', 'Stock balances: one row per item per unit (sum of warehouses, with a split), or per warehouse', { params: [unitQuery, { name: 'lowStock', in: 'query', schema: { type: 'boolean' } }, { name: 'warehouse', in: 'query', schema: { type: 'string' } }, { name: 'byWarehouse', in: 'query', schema: { type: 'boolean' } }, ...pageQuery] }) },
    '/inventory/low-stock': { get: op('Inventory', 'Items at or below reorder level', { params: [unitQuery] }) },
    '/inventory/movements': { get: op('Inventory', 'Stock movement ledger', { params: [unitQuery, { name: 'product', in: 'query', schema: { type: 'string' } }, { name: 'type', in: 'query', schema: { type: 'string' } }, ...pageQuery] }) },
    '/inventory/adjust': { post: op('Inventory', 'Opening balance or manual adjustment (default warehouse unless one is given)', { ok: 201, body: obj(['unit', 'product', 'quantity', 'reason'], { unit: { type: 'string' }, warehouse: { type: 'string' }, product: { type: 'string' }, quantity: { type: 'number', description: 'Positive adds, negative removes' }, unitCost: { type: 'number' }, reason: { type: 'string' }, opening: { type: 'boolean' } }) }) },
    '/inventory/move': { post: op('Inventory', 'Move stock between two warehouses of one unit (instant, at average cost)', { ok: 201, body: obj(['unit', 'product', 'fromWarehouse', 'toWarehouse', 'quantity'], { unit: { type: 'string' }, product: { type: 'string' }, fromWarehouse: { type: 'string' }, toWarehouse: { type: 'string' }, quantity: { type: 'number' }, note: { type: 'string' } }) }) },

    '/inventory/hold': { post: op('Inventory', 'Put free stock on hold (damaged, QC). It stays on hand but cannot be sold, reserved or issued', { ok: 201, body: obj(['unit', 'product', 'quantity', 'reason'], { unit: { type: 'string' }, warehouse: { type: 'string' }, product: { type: 'string' }, quantity: { type: 'number' }, reason: { type: 'string' } }) }) },
    '/inventory/release': { post: op('Inventory', 'Release stock from hold', { ok: 201, body: obj(['unit', 'product', 'quantity', 'reason'], { unit: { type: 'string' }, warehouse: { type: 'string' }, product: { type: 'string' }, quantity: { type: 'number' }, reason: { type: 'string' } }) }) },
    '/inventory/safety': { post: op('Inventory', 'Set safety stock for one warehouse (hidden from sales orders and channels)', { body: obj(['unit', 'product', 'safetyStock'], { unit: { type: 'string' }, warehouse: { type: 'string' }, product: { type: 'string' }, safetyStock: { type: 'number' } }) }) },
    '/inventory/availability': { get: op('Inventory', 'What sales channels may sell per company SKU: on hand - reserved - on hold - safety - company buffer', { params: [unitQuery, { name: 'sku', in: 'query', schema: { type: 'string' } }] }) },

    '/settings/stock-policy': {
      get: op('Stock engine', 'Company stock rules (with defaults filled in)'),
      patch: op('Stock engine', 'Change stock rules (admin). Switching salesReservation reserves or releases open sales orders', { body: obj([], { salesReservation: { type: 'string', enum: ['on_confirm', 'on_dispatch'] }, channelBuffer: { type: 'number' }, returnHandling: { type: 'string', enum: ['restock', 'block'] } }) }),
    },
    '/channel-orders': {
      get: op('Stock engine', 'Orders from sales channels', { params: [unitQuery, { name: 'channel', in: 'query', schema: { type: 'string' } }, { name: 'status', in: 'query', schema: { type: 'string' } }, ...pageQuery] }),
      post: op('Stock engine', 'Take in a channel order and reserve stock. Same channel + externalOrderId again returns the stored order (200, duplicate: true). Short stock saves it as "short" instead of failing', {
        ok: 201,
        body: obj(['channel', 'externalOrderId', 'unit', 'lines'], {
          channel: { type: 'string', enum: ['shopify', 'amazon', 'flipkart', 'api', 'manual'] }, externalOrderId: { type: 'string' }, unit: { type: 'string' }, warehouse: { type: 'string' },
          eventId: { type: 'string' }, customerName: { type: 'string' },
          lines: { type: 'array', items: obj(['quantity'], { sku: { type: 'string' }, product: { type: 'string' }, quantity: { type: 'number' }, unitPrice: { type: 'number' } }) },
        }),
        description: 'Send an Idempotency-Key header to make retries safe for any POST.',
      }),
    },
    '/channel-orders/{id}': { get: op('Stock engine', 'One channel order with its history', { params: [idParam] }) },
    '/channel-orders/{id}/dispatch': { post: op('Stock engine', 'Ship: reserved stock leaves the warehouse (CHANNEL_DISPATCH)', { params: [idParam], body: obj([], { eventId: { type: 'string' } }) }) },
    '/channel-orders/{id}/cancel': { post: op('Stock engine', 'Cancel before dispatch; the reservation is released. Repeats are a no-op', { params: [idParam], body: obj([], { eventId: { type: 'string' }, reason: { type: 'string' } }) }) },
    '/channel-orders/{id}/return': { post: op('Stock engine', 'Record goods coming back (CHANNEL_RETURN at dispatch cost); damaged ones go on hold', { params: [idParam], body: obj(['lines'], { eventId: { type: 'string' }, note: { type: 'string' }, lines: { type: 'array', items: obj(['quantity'], { lineId: { type: 'string' }, sku: { type: 'string' }, product: { type: 'string' }, quantity: { type: 'number' }, condition: { type: 'string', enum: ['good', 'damaged'] } }) } }) }) },
    '/reconciliation': {
      get: op('Stock engine', 'Past stock checks', { params: [unitQuery] }),
      post: op('Stock engine', 'Run a stock check: balances vs ledger vs open orders', { ok: 201, body: obj([], { unit: { type: 'string' } }) }),
    },
    '/reconciliation/{id}': { get: op('Stock engine', 'One stock check with its differences', { params: [idParam] }) },
    '/reconciliation/{id}/fix': { post: op('Stock engine', 'Correct the differences (admin). Writes RECONCILIATION ledger lines; physical stock is not changed', { params: [idParam] }) },
    '/jobs': { get: op('Stock engine', 'Background jobs for your company, with counts per state', { params: [{ name: 'state', in: 'query', schema: { type: 'string', enum: ['queued', 'running', 'succeeded', 'failed', 'dead'] } }] }) },
    '/jobs/{id}/retry': { post: op('Stock engine', 'Queue a failed or dead job again', { params: [idParam] }) },

    '/imports/template.csv': { get: op('Stock import', 'A blank CSV with the expected columns (sku, quantity, warehouse, unit_cost)') },
    '/imports': {
      get: op('Stock import', 'Earlier stock files, newest first', { params: [unitQuery, { name: 'status', in: 'query', schema: { type: 'string' } }, ...pageQuery] }),
      post: op('Stock import', 'Upload a CSV or .xlsx file (raw bytes as the body, file name in X-File-Name). Finds the header row and suggests a column mapping. Nothing changes in stock yet', {
        ok: 201,
        params: [{ name: 'unit', in: 'query', required: true, schema: { type: 'string' } }, { name: 'X-File-Name', in: 'header', schema: { type: 'string', example: 'stock-summary.xlsx' } }],
        description: 'Limits: 10 MB, 20,000 lines, 60 columns. Macro files, executables and anything that is not real CSV/xlsx content are refused (FILE_TYPE). Formulas are never run.',
      }),
    },
    '/imports/{id}': { get: op('Stock import', 'One import: status, mapping, settings, the first lines of the file and counts per line status', { params: [idParam] }) },
    '/imports/{id}/rows': { get: op('Stock import', 'Checked lines with item, warehouse, current stock, change and any problem code', { params: [idParam, { name: 'status', in: 'query', schema: { type: 'string', example: 'error,review' } }, ...pageQuery] }) },
    '/imports/{id}/problems.csv': { get: op('Stock import', 'CSV of the lines that were not applied (errors, review, skipped) with the reason and the original columns', { params: [idParam] }) },
    '/imports/{id}/preview': {
      post: op('Stock import', 'Check every line against current stock. mode "set" = stock count as of asOf (later movements are kept); "add" = add the quantities. Can be repeated until confirmed', {
        params: [idParam],
        body: obj(['mapping'], {
          mapping: obj(['sku', 'quantity'], { sku: { type: 'integer', description: 'column index' }, quantity: { type: 'integer' }, warehouse: { type: 'integer' }, unitCost: { type: 'integer' }, name: { type: 'integer' } }),
          mode: { type: 'string', enum: ['set', 'add'], default: 'set' },
          asOf: { type: 'string', example: '2026-11-10', description: 'Date (end of that day, IST) or date-time. Not in the future' },
          warehouse: { type: 'string', description: 'Warehouse for lines without a warehouse column' },
        }),
        description: 'Line codes - errors: MISSING_SKU, MISSING_QUANTITY, INVALID_QUANTITY, NEGATIVE_QUANTITY, INVALID_COST, UNKNOWN_SKU, UNKNOWN_WAREHOUSE, WAREHOUSE_INACTIVE, DUPLICATE_ROW. Needs a decision: NEWER_COUNT, BELOW_COMMITTED, NEGATIVE_RESULT. Warnings: LATER_MOVEMENTS, ITEM_INACTIVE.',
      }),
    },
    '/imports/{id}/confirm': {
      post: op('Stock import', 'Apply the ok and warning lines (STOCK_IMPORT ledger entries). Up to 300 lines are applied straight away; bigger files go to the background worker (status "applying")', {
        params: [idParam], body: obj([], { allowDuplicate: { type: 'boolean', description: 'Needed when the same file was imported before (otherwise 409 DUPLICATE_FILE)' } }),
      }),
    },
    '/imports/{id}/review': {
      post: op('Stock import', 'Decide lines waiting for a person: skip any of them, or apply a NEWER_COUNT line anyway', {
        params: [idParam], body: obj(['decisions'], { decisions: { type: 'array', items: obj(['line', 'action'], { line: { type: 'integer' }, action: { type: 'string', enum: ['apply', 'skip'] } }) } }),
      }),
    },
    '/imports/{id}/cancel': { post: op('Stock import', 'Drop an import that has not been applied', { params: [idParam] }) },
    '/channel-stock': {
      get: op('Stock import', 'Sellable stock per company SKU and what each channel is shown after its share. With ?channel= one figure per SKU for that channel', {
        params: [unitQuery, { name: 'channel', in: 'query', schema: { type: 'string', enum: ['shopify', 'amazon', 'flipkart', 'api'] } }, { name: 'sku', in: 'query', schema: { type: 'string' } }],
      }),
    },
    '/channel-stock/allocation': {
      put: op('Stock import', 'Set one channel\'s share of a SKU: all (removes the rule), off, percent (0-100, rounded down) or cap (a maximum)', {
        body: obj(['sku', 'channel', 'mode'], { sku: { type: 'string' }, channel: { type: 'string', enum: ['shopify', 'amazon', 'flipkart', 'api'] }, mode: { type: 'string', enum: ['all', 'off', 'percent', 'cap'] }, value: { type: 'number' }, note: { type: 'string' } }),
        description: 'Shares only limit what is advertised. Every order still reserves from the one central balance, so shares may add up to more than 100% without overselling.',
      }),
    },

    // ---- TallyPrime (Stage 5) ----
    '/integrations/tally': {
      get: op('Tally', 'Tally connections with live state (connected / offline / error / awaiting_bridge) (admin, manager)'),
      post: op('Tally', 'Create a connection for one or more units. Answers with a one-time pairing code valid 15 minutes (admin)', { ok: 201, body: obj(['name', 'units'], { name: { type: 'string', example: 'Head office Tally' }, units: { type: 'array', items: { type: 'string' } } }) }),
    },
    '/integrations/tally/{id}': {
      get: op('Tally', 'One connection: bridge, Tally company, health. Never includes tokens', { params: [idParam] }),
      patch: op('Tally', 'Change name, units, Tally company, voucher types, warehouse-to-godown map, post-from date, pause posting (admin)', {
        params: [idParam],
        body: { type: 'object', properties: { name: { type: 'string' }, units: { type: 'array', items: { type: 'string' } }, company: { type: 'string' }, voucherTypes: { type: 'object', example: { sale: 'Delivery Note' } }, godowns: { type: 'object', example: { '<warehouseId>': 'Showroom' } }, defaultGodown: { type: 'string' }, postingEnabled: { type: 'boolean' }, postFrom: { type: 'string', format: 'date-time' }, enabled: { type: 'boolean' } } },
      }),
      delete: op('Tally', 'Disconnect: signs the bridge out, removes mappings and unsent postings, keeps posted history (admin)', { params: [idParam] }),
    },
    '/integrations/tally/{id}/pairing': { post: op('Tally', 'New pairing code (e.g. for a new PC). The current bridge keeps working until the new one pairs (admin)', { params: [idParam] }) },
    '/integrations/tally/{id}/revoke': { post: op('Tally', 'Sign the bridge out immediately (admin)', { params: [idParam] }) },
    '/integrations/tally/{id}/commands': { post: op('Tally', 'Ask the bridge to sync items, read stock or test Tally on its next heartbeat', { params: [idParam], body: obj(['command'], { command: { type: 'string', enum: ['sync_masters', 'read_stock', 'test_tally'] } }) }) },
    '/integrations/tally/{id}/items': {
      get: op('Tally', 'Our items with their Tally stock item (mapped / unmapped)', { params: [idParam, unitQuery, ...pageQuery, { name: 'search', in: 'query', schema: { type: 'string' } }, { name: 'status', in: 'query', schema: { type: 'string', enum: ['mapped', 'unmapped'] } }] }),
      put: op('Tally', 'Map an item to a Tally stock item, or unmap it with externalId null (admin)', { params: [idParam], body: obj(['product'], { product: { type: 'string' }, externalId: { type: 'string', nullable: true, example: 'Brass Rod 12mm' } }) }),
    },
    '/integrations/tally/{id}/items/auto-match': { post: op('Tally', 'Match unmapped items whose code, catalog key or unique name equals a Tally item name (admin)', { params: [idParam] }) },
    '/integrations/tally/{id}/tally-items': { get: op('Tally', 'Stock items read from Tally (for the mapping picker)', { params: [idParam, { name: 'search', in: 'query', schema: { type: 'string' } }] }) },
    '/integrations/tally/{id}/stock': { get: op('Tally', 'Tally closing stock next to StockFlow\'s, per mapped item', { params: [idParam] }) },
    '/integrations/tally/{id}/stock/count': { post: op('Tally', 'Turn Tally\'s figures into a stock-count import (reviewed on the Stock import screen). Never posted back to Tally', { ok: 201, params: [idParam], body: obj(['warehouse'], { warehouse: { type: 'string' }, onlyDifferent: { type: 'boolean' } }) }) },
    '/integrations/tally/{id}/postings': { get: op('Tally', 'The outbox: vouchers waiting, posted, failed, blocked (unmapped item) or skipped', { params: [idParam, ...pageQuery, { name: 'status', in: 'query', schema: { type: 'string', enum: ['pending', 'blocked', 'sending', 'posted', 'failed', 'dead', 'skipped'] } }] }) },
    '/integrations/tally/{id}/postings/collect': { post: op('Tally', 'Look for new stock movements now instead of on the bridge\'s next call', { params: [idParam] }) },
    '/integrations/tally/{id}/postings/{postingId}': { get: op('Tally', 'One posting with its movements and the exact voucher XML', { params: [idParam, { name: 'postingId', in: 'path', required: true, schema: { type: 'string' } }] }) },
    '/integrations/tally/{id}/postings/{postingId}/retry': { post: op('Tally', 'Queue a failed, parked or skipped posting again (same REMOTEID, so never a duplicate)', { params: [idParam, { name: 'postingId', in: 'path', required: true, schema: { type: 'string' } }] }) },
    '/integrations/tally/{id}/postings/{postingId}/skip': { post: op('Tally', 'Do not post this one (e.g. entered in Tally by hand); a reason is required', { params: [idParam, { name: 'postingId', in: 'path', required: true, schema: { type: 'string' } }], body: obj(['reason'], { reason: { type: 'string' } }) }) },
    '/integrations/tally/{id}/history': { get: op('Tally', 'Sync history: pairing, item reads, stock reads, postings, errors (90 days)', { params: [idParam, ...pageQuery] }) },

    // ---- Integration Control Centre (Stage 6) ----
    '/integrations': {
      get: op('Integrations', 'Control Centre: every connection (Tally included) with state, mode, configuration gaps and 24-hour problem counts'),
      post: op('Integrations', 'Create an API connection (Shopify, Amazon, Flipkart, WhatsApp). Starts in the connector\'s first mode (simulated); a set-up test is queued when nothing is missing (admin)', { ok: 201, body: obj(['provider', 'name', 'units'], { provider: { type: 'string', example: 'shopify' }, name: { type: 'string' }, units: { type: 'array', items: { type: 'string' } }, mode: { type: 'string', enum: ['simulated', 'sandbox', 'live'] }, account: { type: 'string', description: 'Shop domain, seller id or phone number id' }, settings: { type: 'object' } }) }),
    },
    '/integrations/providers': { get: op('Integrations', 'Connectors StockFlow knows: modes, capabilities, credential fields, settings fields, what a live connection needs') },
    '/integrations/{id}': {
      get: op('Integrations', 'One connection. Credentials only as { set, preview }', { params: [idParam] }),
      patch: op('Integrations', 'Change name, units, mode, account, settings or switch on/off. A new mode or account clears items, mapping and cursors; going live switches stock updates and order import off (admin)', { params: [idParam], body: obj([], { name: { type: 'string' }, units: { type: 'array', items: { type: 'string' } }, mode: { type: 'string' }, account: { type: 'string' }, enabled: { type: 'boolean' }, settings: { type: 'object', example: { stockPushEnabled: true, schedule: { orders: 10 } } } }) }),
      delete: op('Integrations', 'Disconnect: credentials, items and mapping deleted; orders and history kept (admin)', { params: [idParam] }),
    },
    '/integrations/{id}/credentials': { put: op('Integrations', 'Save credentials (encrypted, write-only). An empty string deletes one. Queues a connection test (admin)', { params: [idParam], body: obj(['values'], { values: { type: 'object', example: { accessToken: 'shpat_...', webhookSecret: '...' } } }) }) },
    '/integrations/{id}/webhook-key': { post: op('Integrations', 'Make a new webhook address; the old one stops working (admin)', { params: [idParam] }) },
    '/integrations/{id}/run': { post: op('Integrations', 'Run a task now and wait for the result: test, items, stock_push (force resends all) or orders. Provider failures answer 502 with the provider\'s message', { params: [idParam], body: obj(['task'], { task: { type: 'string', enum: ['test', 'items', 'stock_push', 'orders'] }, force: { type: 'boolean' } }) }) },
    '/integrations/{id}/history': { get: op('Integrations', 'Sync history of any connection (90 days)', { params: [idParam, ...pageQuery, { name: 'status', in: 'query', schema: { type: 'string', enum: ['ok', 'warning', 'error'] } }] }) },
    '/integrations/{id}/jobs': { get: op('Integrations', 'This connection\'s background runs (latest 50)', { params: [idParam] }) },
    '/integrations/{id}/items': {
      get: op('Integrations', 'Our items in the connection\'s units with their linked listing and last stock sent', { params: [idParam, ...pageQuery, { name: 'status', in: 'query', schema: { type: 'string', enum: ['mapped', 'unmapped'] } }, { name: 'search', in: 'query', schema: { type: 'string' } }] }),
      put: op('Integrations', 'Link an item to a listing (externalId), or unlink with null (admin)', { params: [idParam], body: obj(['product'], { product: { type: 'string' }, externalId: { type: 'string', nullable: true }, allowUnitDifference: { type: 'boolean' } }) }),
    },
    '/integrations/{id}/items/auto-match': { post: op('Integrations', 'Link unmapped items whose company SKU or code equals a listing SKU (admin)', { params: [idParam] }) },
    '/integrations/{id}/external-items': { get: op('Integrations', 'Listings read from the provider (for the mapping picker)', { params: [idParam, { name: 'search', in: 'query', schema: { type: 'string' } }] }) },
    '/integrations/{id}/webhooks': { get: op('Integrations', 'Webhook events received (30 days): received, processed, ignored, failed', { params: [idParam, ...pageQuery] }) },
    '/integrations/{id}/webhooks/{inboxId}/retry': { post: op('Integrations', 'Process a failed event again', { params: [idParam, { name: 'inboxId', in: 'path', required: true, schema: { type: 'string' } }] }) },
    '/integrations/{id}/simulator': { get: op('Integrations', 'Simulated mode: the pretend shop\'s listings and orders (Simulated connections only)', { params: [idParam] }) },
    '/integrations/{id}/simulate': { post: op('Integrations', 'Make something happen in the pretend shop: new_order, ship_order, cancel_order, return_order, archive_listing, restore_listing. Delivered as a signed webhook when the connector has webhooks, otherwise on the next order fetch', { params: [idParam], body: obj(['event'], { event: { type: 'string', enum: ['new_order', 'ship_order', 'cancel_order', 'return_order', 'archive_listing', 'restore_listing'] } }) }) },
    '/integrations/{id}/oauth/start': { post: op('Integrations', '"Connect with Shopify / Amazon / Flipkart": returns { url } for the browser to open, and sets the one-time state cookie (HttpOnly, path /api/oauth) that the next steps check. Sandbox or Live mode only; 409 OAUTH_APP_NOT_CONFIGURED when StockFlow\'s marketplace app is not set up on this server (admin)', { params: [idParam] }) },
    '/integrations/{id}/whatsapp/templates': { get: op('WhatsApp', 'The connection\'s message templates as last read from Meta (or the simulator): name, language, category, status (only APPROVED can be sent), body text and how many {{n}} values it takes', { params: [idParam] }) },
    '/integrations/{id}/whatsapp/templates/sync': { post: op('WhatsApp', 'Read the templates again from Meta now (also done after every passing connection test). Needs the WhatsApp module (402 PLAN_REQUIRED)', { params: [idParam] }) },
    '/integrations/{id}/whatsapp/messages': {
      get: op('WhatsApp', 'Messages sent (or skipped, with the reason) for this connection, newest first, with counts per status and this month\'s usage against the plan allowance { used, allowance, inPlan, monthStart }', { params: [idParam, { name: 'status', in: 'query', schema: { type: 'string', enum: ['queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'skipped'] } }, { name: 'purpose', in: 'query', schema: { type: 'string', enum: ['order_dispatched', 'payment_reminder', 'low_stock', 'manual', 'test'] } }, { name: 'search', in: 'query', schema: { type: 'string' }, description: 'Number, contact name or document number' }, ...pageQuery] }),
      post: op('WhatsApp', 'Send one approved template by hand: to a customer or supplier who has opted in (409 NO_OPT_IN otherwise), or to any number as a test. Queued and sent by the job queue; counts against the monthly allowance (409 MESSAGE_NOT_SENT with the reason when it cannot go)', { ok: 201, params: [idParam], body: obj(['template'], { template: { type: 'string', example: 'stockflow_order_dispatched' }, language: { type: 'string', example: 'en' }, variables: { type: 'array', items: { type: 'string' }, example: ['Sharma Traders', 'SO-HQ-00012', 'Acme Industries'] }, customer: { type: 'string' }, supplier: { type: 'string' }, to: { type: 'string', example: '+91 98765 43210' } }) }),
    },
    '/integrations/{id}/whatsapp/run': { post: op('WhatsApp', 'Run the automations now instead of waiting for the hourly run and the send hour: payment reminders due today, the stock alert, and any dispatch notices missed in the last 3 hours. Dedupe keys keep it to one message per event', { params: [idParam] }) },
    '/integrations/{id}/whatsapp/messages/{messageId}/retry': { post: op('WhatsApp', 'Queue a failed message again - only one that never reached WhatsApp (no WhatsApp message id)', { params: waMessageParams }) },
    '/integrations/{id}/whatsapp/messages/{messageId}/simulate': { post: op('WhatsApp', 'Simulated mode only (409 SIMULATED_ONLY): make Meta report deliver, read, fail or a STOP reply for this message. Sent as a signed webhook through the public receiver', { params: waMessageParams, body: obj(['event'], { event: { type: 'string', enum: ['deliver', 'read', 'fail', 'reply_stop'] } }) }) },
    '/oauth/{provider}/begin': { get: op('OAuth', 'Browser step 1 (public): checks the state cookie from the start call matches, then redirects (302) to the marketplace\'s consent page', { auth: false, params: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string', enum: ['shopify', 'amazon', 'flipkart'] } }, { name: 'state', in: 'query', required: true, schema: { type: 'string' } }] }) },
    '/oauth/{provider}/login': { get: op('OAuth', 'Amazon only (public): the app\'s log-in URI. Checks amazon_callback_uri is an Amazon address and redirects back to it with amazon_state, our state and redirect_uri', { auth: false, params: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string', enum: ['shopify', 'amazon', 'flipkart'] } }, { name: 'amazon_callback_uri', in: 'query', schema: { type: 'string' } }, { name: 'amazon_state', in: 'query', schema: { type: 'string' } }] }) },
    '/oauth/{provider}/callback': { get: op('OAuth', 'Where the marketplace sends the browser back (public). Checks the state (single use, 15 minutes, must match the cookie from the start call) and, for Shopify, the hmac; swaps the code for tokens (stored encrypted); queues a connection test; redirects (302) to /integrations/{id}?oauth=connected|failed&reason=...', { auth: false, params: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string', enum: ['shopify', 'amazon', 'flipkart'] } }, { name: 'state', in: 'query', schema: { type: 'string' } }, { name: 'code', in: 'query', schema: { type: 'string' } }] }) },
    '/webhooks/shopify/compliance': { post: op('Webhooks', 'Shopify\'s mandatory privacy webhooks for StockFlow\'s Shopify app (one address for every store; X-Shopify-Topic customers/data_request, customers/redact or shop/redact). Signed with SHOPIFY_API_SECRET; 401 on a bad signature', { auth: false }) },
    '/webhooks/{provider}/{key}': {
      post: op('Webhooks', 'Provider webhook. The body is checked against the provider\'s signature header over the raw bytes, stored once per event id and processed by the job queue. 401 on a bad signature, 404 for an unknown address', { auth: false, params: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string' } }, { name: 'key', in: 'path', required: true, schema: { type: 'string' } }] }),
      get: op('Webhooks', 'Verification handshake for providers that use one. WhatsApp: hub.mode=subscribe, hub.verify_token (shown on the connection screen) and hub.challenge, which is echoed back as text; 403 WEBHOOK_VERIFY_FAILED on a wrong token', { auth: false, params: [{ name: 'provider', in: 'path', required: true, schema: { type: 'string' } }, { name: 'key', in: 'path', required: true, schema: { type: 'string' } }] }),
    },

    // ---- The Tally Bridge's own API (token: Authorization: Bridge sfb_...) ----
    '/tally-bridge/pair': { post: { ...op('Tally Bridge', 'Exchange a pairing code for a bridge token (shown once)', { auth: false, body: obj(['code'], { code: { type: 'string', example: 'K7QF-2M9D' }, machineName: { type: 'string' }, bridgeVersion: { type: 'string' } }) }) } },
    '/tally-bridge/heartbeat': { post: { ...op('Tally Bridge', 'Every 30 s: is Tally answering, which companies are open. Answers with settings and waiting commands', { body: obj(['tallyReachable'], { tallyReachable: { type: 'boolean' }, tallyProduct: { type: 'string' }, companies: { type: 'array', items: { type: 'string' } }, error: { type: 'string' } }) }), security: [{ bridgeToken: [] }] } },
    '/tally-bridge/masters': { post: { ...op('Tally Bridge', 'Stock items and godowns read from Tally; unmapped items are matched automatically', { body: obj(['items'], { company: { type: 'string' }, items: { type: 'array', items: obj(['name'], { name: { type: 'string' }, group: { type: 'string' }, baseUnit: { type: 'string' } }) }, godowns: { type: 'array', items: { type: 'string' } } }) }), security: [{ bridgeToken: [] }] } },
    '/tally-bridge/stock': { post: { ...op('Tally Bridge', 'Closing quantities from Tally (comparison only)', { body: obj(['items'], { company: { type: 'string' }, readAt: { type: 'string' }, items: { type: 'array', items: obj(['name', 'quantity'], { name: { type: 'string' }, quantity: { type: 'number' }, rate: { type: 'number' } }) } }) }), security: [{ bridgeToken: [] }] } },
    '/tally-bridge/postings/lease': { post: { ...op('Tally Bridge', 'Take the next vouchers to post (oldest first, leased for 5 minutes)', { body: { type: 'object', properties: { limit: { type: 'integer', maximum: 50 } } } }), security: [{ bridgeToken: [] }] } },
    '/tally-bridge/postings/{id}/result': { post: { ...op('Tally Bridge', 'Tally\'s raw answer (or the transport error). StockFlow decides: posted, retry later, or parked after 8 tries', { params: [idParam], body: { type: 'object', properties: { response: { type: 'string' }, error: { type: 'string' } } } }), security: [{ bridgeToken: [] }] } },
    '/tally-bridge/log': { post: { ...op('Tally Bridge', 'A line for the sync history from the bridge', { body: obj(['level', 'message'], { level: { type: 'string', enum: ['info', 'warning', 'error'] }, message: { type: 'string' } }) }), security: [{ bridgeToken: [] }] } },

    '/warehouses': {
      get: op('Warehouses', 'Warehouses with the stock each holds', { params: [unitQuery, { name: 'includeInactive', in: 'query', schema: { type: 'boolean' } }, { name: 'includeJobWorkers', in: 'query', schema: { type: 'boolean' }, description: 'Also list job worker warehouses (kind job_worker; managed by job work orders)' }] }),
      post: op('Warehouses', 'Add a warehouse to a unit (admin, manager)', { ok: 201, body: obj(['unit', 'code', 'name'], { unit: { type: 'string' }, code: { type: 'string', example: 'GD2' }, name: { type: 'string' }, kind: { type: 'string', enum: ['store', 'godown', 'shop', 'production', 'third_party', 'other'] }, address: { type: 'string' }, isDefault: { type: 'boolean' } }) }),
    },
    '/warehouses/{id}': {
      get: op('Warehouses', 'One warehouse with its stock', { params: [idParam] }),
      patch: op('Warehouses', 'Rename, make default, or switch off (only when empty; code and unit are fixed)', { params: [idParam], body: obj([], { name: { type: 'string' }, kind: { type: 'string' }, address: { type: 'string' }, active: { type: 'boolean' }, isDefault: { type: 'boolean', enum: [true] } }) }),
    },

    '/skus': {
      get: op('Company SKUs', 'Company SKUs with linked items and stock in your units', { params: [{ name: 'search', in: 'query', schema: { type: 'string' } }, { name: 'brand', in: 'query', schema: { type: 'string' }, description: 'Brand id, or "none" for SKUs outside any brand' }, ...pageQuery] }),
      post: op('Company SKUs', 'Create a company SKU (admin, manager)', { ok: 201, body: obj(['code', 'name'], { code: { type: 'string', example: 'PREMIUM-FAUCET' }, name: { type: 'string' }, uom: { type: 'string' }, category: { type: 'string' }, barcode: { type: 'string' }, description: { type: 'string' }, brand: { type: 'string', nullable: true } }) }),
    },
    '/skus/{id}': {
      get: op('Company SKUs', 'One SKU with its items per unit', { params: [idParam] }),
      patch: op('Company SKUs', 'Edit a SKU (the code is fixed)', { params: [idParam], body: { type: 'object' } }),
    },

    '/suppliers': { get: op('Partners', 'List suppliers (needs Purchasing or Job Work)', { params: [{ name: 'jobWorker', in: 'query', schema: { type: 'boolean' } }, ...pageQuery] }), post: op('Partners', 'Create supplier', { ok: 201, body: obj(['name'], { name: { type: 'string' }, email: { type: 'string' }, leadTimeDays: { type: 'integer' }, jobWorker: { type: 'boolean', description: 'Does job work on your material' }, ...whatsappContact }) }) },
    '/suppliers/{id}': { get: op('Partners', 'Get a supplier', { params: [idParam] }), patch: op('Partners', 'Edit a supplier (same fields as create)', { params: [idParam], body: { type: 'object' } }) },
    '/customers/{id}': { get: op('Partners', 'Get a customer', { params: [idParam] }), patch: op('Partners', 'Edit a customer (same fields as create)', { params: [idParam], body: { type: 'object' } }) },
    '/customers': { get: op('Partners', 'List customers', { params: pageQuery }), post: op('Partners', 'Create customer', { ok: 201, body: obj(['name'], { name: { type: 'string' }, email: { type: 'string' }, ...whatsappContact }) }) },

    '/purchases': {
      get: op('Purchasing', 'List purchase orders', { params: [unitQuery, { name: 'pending', in: 'query', schema: { type: 'boolean' } }, ...pageQuery] }),
      post: op('Purchasing', 'Create purchase order', { ok: 201, body: obj(['unit', 'supplier', 'lines'], { unit: { type: 'string' }, supplier: { type: 'string' }, expectedDate: { type: 'string', format: 'date' }, lines: { type: 'array', items: line({ unitPrice: { type: 'number' } }) } }) }),
    },
    '/purchases/{id}': { get: op('Purchasing', 'Get purchase order', { params: [idParam] }) },
    '/purchases/{id}/cancel': { post: op('Purchasing', 'Cancel an open PO with nothing received', { params: [idParam] }) },
    '/purchases/{id}/close': { post: op('Purchasing', 'Close a partially received PO', { params: [idParam] }) },
    '/receipts': {
      get: op('Purchasing', 'List material receipts (GRN)', { params: [unitQuery, ...pageQuery] }),
      post: op('Purchasing', 'Receive materials (against a PO or direct)', { ok: 201, body: obj(['lines'], { purchaseOrder: { type: 'string' }, unit: { type: 'string' }, supplier: { type: 'string' }, lines: { type: 'array', items: line({ unitCost: { type: 'number' } }) } }) }),
    },

    '/bom': {
      get: op('Manufacturing', 'List bills of materials', { params: [unitQuery, ...pageQuery] }),
      post: op('Manufacturing', 'Create a BOM (new version supersedes the old one)', { ok: 201, body: obj(['unit', 'product', 'components'], { unit: { type: 'string' }, product: { type: 'string' }, outputQuantity: { type: 'number', example: 1 }, components: { type: 'array', items: line() } }) }),
    },
    '/bom/{id}': { get: op('Manufacturing', 'Get a BOM with its components', { params: [idParam] }) },
    '/bom/{id}/deactivate': { post: op('Manufacturing', 'Retire a BOM version', { params: [idParam] }) },
    '/production/{id}': { get: op('Manufacturing', 'Get a production order with its materials', { params: [idParam] }) },
    '/production': {
      get: op('Manufacturing', 'List production orders', { params: [unitQuery, ...pageQuery] }),
      post: op('Manufacturing', 'Create production order', { ok: 201, body: obj(['unit', 'quantity'], { unit: { type: 'string' }, bom: { type: 'string' }, product: { type: 'string' }, quantity: { type: 'number', example: 10 } }) }),
    },
    '/production/{id}/start': { post: op('Manufacturing', 'Start: reserve all materials', { params: [idParam] }) },
    '/production/{id}/complete': { post: op('Manufacturing', 'Complete: consume materials, add finished goods', { params: [idParam], body: { type: 'object', properties: { producedQuantity: { type: 'number' }, consumption: { type: 'array', items: line() } } } }) },
    '/production/{id}/cancel': { post: op('Manufacturing', 'Cancel and release reservations', { params: [idParam] }) },

    '/job-work': {
      get: op('Job Work', 'List job work orders, each with its material account', { params: [unitQuery, { name: 'status', in: 'query', schema: { type: 'string', enum: ['open', 'at_worker', 'partially_received', 'received', 'completed', 'cancelled'] } }, { name: 'open', in: 'query', schema: { type: 'boolean' } }, { name: 'jobWorker', in: 'query', schema: { type: 'string' } }, { name: 'search', in: 'query', schema: { type: 'string' }, description: 'Order number, process or challan number' }, ...pageQuery] }),
      post: op('Job Work', 'Plan a job work order (materials typed in, or from a BOM)', {
        ok: 201,
        body: obj(['unit', 'jobWorker', 'process', 'quantity'], {
          unit: { type: 'string' }, jobWorker: { type: 'string', description: 'A supplier with jobWorker: true' }, process: { type: 'string', example: 'Powder coating' },
          product: { type: 'string', description: 'Item the job worker sends back' }, bom: { type: 'string' }, quantity: { type: 'number', example: 50 },
          materials: { type: 'array', items: line(), description: 'For the full quantity' }, warehouse: { type: 'string' }, ratePerUnit: { type: 'number', example: 12 },
          expectedDate: { type: 'string', format: 'date' }, notes: { type: 'string' },
        }),
      }),
    },
    '/job-work/workers': { get: op('Job Work', 'Per job worker: value of your material they hold, open and late orders, GST return-by date', { params: [unitQuery] }) },
    '/job-work/{id}': { get: op('Job Work', 'One order with challans, receipts, returns, material account and costing', { params: [idParam] }) },
    '/job-work/{id}/challans/{number}': { get: op('Job Work', 'Data for a printed delivery challan', { params: [idParam, { name: 'number', in: 'path', required: true, schema: { type: 'string', example: 'DC-U2-00001' } }] }) },
    '/job-work/{id}/issue': { post: op('Job Work', 'Send material to the job worker under a new delivery challan', { ok: 201, params: [idParam], body: obj(['lines'], { lines: jwLines, vehicleNumber: { type: 'string' }, note: { type: 'string' } }) }) },
    '/job-work/{id}/receive': { post: op('Job Work', 'Goods back: good and rejected pieces, actual use (else standard) and wastage', { ok: 201, params: [idParam], body: obj(['quantity'], { quantity: { type: 'number' }, rejectedQuantity: { type: 'number' }, consumption: jwLines, scrap: jwLines, workerChallan: { type: 'string' }, note: { type: 'string' } }) }) },
    '/job-work/{id}/return': { post: op('Job Work', 'Unused material back from the job worker', { ok: 201, params: [idParam], body: obj(['lines'], { lines: jwLines, note: { type: 'string' } }) }) },
    '/job-work/{id}/close': { post: op('Job Work', 'Finish now (admin, manager). 409 MATERIAL_AT_JOB_WORKER unless nothing is left out or writeOff is true with a note', { params: [idParam], body: obj([], { writeOff: { type: 'boolean' }, note: { type: 'string' } }) }) },
    '/job-work/{id}/cancel': { post: op('Job Work', 'Cancel an order nothing was sent on', { params: [idParam], body: obj([], { note: { type: 'string' } }) }) },

    '/transfers': {
      get: op('Transfers', 'List transfers (either side)', { params: [unitQuery, { name: 'pending', in: 'query', schema: { type: 'boolean' } }, ...pageQuery] }),
      post: op('Transfers', 'Create inter-unit transfer', {
        ok: 201,
        description: 'Destination items are resolved by catalog key unless toProduct is given. Set dispatch=true to dispatch immediately.',
        body: obj(['fromUnit', 'toUnit', 'lines'], { fromUnit: { type: 'string' }, toUnit: { type: 'string' }, dispatch: { type: 'boolean' }, lines: { type: 'array', items: line({ toProduct: { type: 'string' } }) } }),
      }),
    },
    '/transfers/{id}': { get: op('Transfers', 'Get a transfer with its lines, brands and history', { params: [idParam] }) },
    '/transfers/{id}/dispatch': { post: op('Transfers', 'Dispatch: deduct from source unit', { params: [idParam] }) },
    '/transfers/{id}/receive': { post: op('Transfers', 'Receive: add to destination unit', { params: [idParam] }) },
    '/transfers/{id}/cancel': { post: op('Transfers', 'Cancel; in-transit stock returns to source', { params: [idParam] }) },

    '/sales': {
      get: op('Sales', 'List sales orders', { params: [unitQuery, { name: 'outstanding', in: 'query', schema: { type: 'boolean' } }, ...pageQuery] }),
      post: op('Sales', 'Create sales order', { ok: 201, body: obj(['unit', 'customer', 'lines'], { unit: { type: 'string' }, customer: { type: 'string' }, taxRate: { type: 'number', example: 18 }, lines: { type: 'array', items: line({ unitPrice: { type: 'number' } }) } }) }),
    },
    '/sales/{id}': { get: op('Sales', 'Get a sales order', { params: [idParam] }) },
    '/sales/{id}/dispatch': { post: op('Sales', 'Dispatch: deduct inventory', { params: [idParam] }) },
    '/sales/{id}/invoice': { post: op('Sales', 'Generate invoice for a dispatched order', { ok: 201, params: [idParam], body: { type: 'object', properties: { dueInDays: { type: 'integer' } } } }) },
    '/sales/{id}/cancel': { post: op('Sales', 'Cancel an undispatched order', { params: [idParam] }) },
    '/invoices': { get: op('Sales', 'List invoices', { params: [unitQuery, ...pageQuery] }) },
    '/invoices/{id}': { get: op('Sales', 'Get invoice', { params: [idParam] }) },
    '/invoices/{id}/pay': { post: op('Sales', 'Mark invoice paid', { params: [idParam] }) },

    '/dashboard': { get: op('Reports', 'Dashboard summary', { params: reportParams }) },
    '/reports/stock': { get: op('Reports', 'Stock valuation by item and unit', { params: reportParams }) },
    '/reports/movements': { get: op('Reports', 'Movement totals by type', { params: reportParams }) },
    '/reports/manufacturing': { get: op('Reports', 'Production output, cost and consumption', { params: reportParams }) },
    '/reports/purchases': { get: op('Reports', 'Purchases by month and supplier', { params: reportParams }) },
    '/reports/sales': { get: op('Reports', 'Sales, margin, customers, products', { params: reportParams }) },
    '/billing/catalog': { get: op('Billing', 'Public price list: plans, modules, add-ons', { auth: false }) },
    '/billing/subscription': { get: op('Billing', 'Current plan, usage against limits and payment history') },
    '/billing/quote': { post: op('Billing', 'Price a selection (server-side): lines, credit, GST, total, and whether it is new/upgrade/renewal/downgrade', { body: obj(['selection'], { selection: selectionBody }) }) },
    '/billing/mock/pay': { post: op('Billing', 'Test payments only: approve a mock checkout order, returning the values a real gateway would send to /billing/verify. 404 when a real gateway is configured', { body: obj(['orderId'], { orderId: { type: 'string' } }) }) },
    '/billing/checkout': { post: op('Billing', 'Create a Razorpay order for a selection (admin). Amount is computed by the server.', { ok: 201, body: obj(['selection'], { selection: selectionBody }) }) },
    '/billing/verify': { post: op('Billing', 'Verify the Checkout signature, confirm capture with Razorpay, activate the plan', { body: obj(['orderId', 'paymentId', 'signature'], { orderId: { type: 'string' }, paymentId: { type: 'string' }, signature: { type: 'string' } }) }) },
    '/billing/change': {
      post: op('Billing', 'Move to Free, or schedule a cheaper plan for the next renewal (no payment)', { body: obj(['selection'], { selection: selectionBody }) }),
      delete: op('Billing', 'Cancel a scheduled plan change'),
    },
    '/billing/invoices/{id}': { get: op('Billing', 'GST invoice for one of our charges', { params: [idParam] }) },
    '/billing/webhook': { post: op('Billing', 'Razorpay webhook (HMAC over the raw body, X-Razorpay-Signature; deduplicated by X-Razorpay-Event-Id)', { auth: false }) },
    '/billing/quotes': {
      get: op('Billing', 'Your requests and quotes, newest first, with the amount payable today on a quoted or accepted one (admin)', { params: [{ name: 'open', in: 'query', schema: { type: 'boolean' } }] }),
      post: op('Billing', 'Ask StockFlow for a quote: modules, extra units, higher limits or a message. 400 ALREADY_INCLUDED for a module your plan has; 409 TOO_MANY_OPEN_REQUESTS after three open ones (admin)', {
        ok: 201,
        body: obj([], {
          modules: { type: 'array', items: { type: 'string' } },
          extraUnits: { type: 'integer' },
          limits: { type: 'object', properties: { users: { type: 'integer' }, warehouses: { type: 'integer' }, connectors: { type: 'integer' }, whatsappMessagesPerMonth: { type: 'integer' } } },
          cycle: { type: 'string', enum: ['monthly', 'yearly'] },
          message: { type: 'string' },
        }),
      }),
    },
    '/billing/quotes/{id}': { get: op('Billing', 'One quote with its package, list price, agreed price, discount and history (admin)', { params: [idParam] }) },
    '/billing/quotes/{id}/accept': { post: op('Billing', 'Accept a quote before it expires (409 QUOTE_EXPIRED after) (admin)', { params: [idParam] }) },
    '/billing/quotes/{id}/decline': { post: op('Billing', 'Decline a quote (admin)', { params: [idParam], body: obj([], { reason: { type: 'string' } }) }) },
    '/billing/quotes/{id}/withdraw': { post: op('Billing', 'Withdraw a request that has not been quoted yet (admin)', { params: [idParam] }) },
    '/billing/quotes/{id}/checkout': { post: op('Billing', 'Open a payment for an accepted quote: the agreed price, less credit for unused paid days, plus GST. Paying applies the quote (admin)', { ok: 201, params: [idParam] }) },
    '/billing/history': { get: op('Billing', 'Every change to your plan, modules and limits, with who made it and before/after (admin)', { params: pageQuery }) },
    '/platform/summary': { get: op('Platform', 'MRR, ARR, companies by status, collections this month (StockFlow team only)') },
    '/platform/tenants': {
      get: op('Platform', 'All companies with plan, status, usage and lifetime value'),
      post: op('Platform', 'Set up a new customer company (trial) and its admin login', { ok: 201, body: obj(['companyName', 'name', 'email', 'password'], { companyName: { type: 'string' }, state: { type: 'string' }, gstin: { type: 'string' }, name: { type: 'string' }, email: { type: 'string' }, password: { type: 'string' }, contactPhone: { type: 'string' }, sendLogin: { type: 'boolean', description: 'Email the login details to the customer' } }) }),
    },
    '/platform/tenants/{id}': {
      get: op('Platform', 'One company: subscription, usage against every limit, contract, payments, quotes and entitlement history', { params: [idParam] }),
      patch: op('Platform', 'Suspend or re-activate a company (StockFlow team only)', { params: [idParam], body: obj(['active'], { active: { type: 'boolean' } }) }),
    },
    '/platform/tenants/{id}/extend-trial': { post: op('Platform', 'Give a company extra trial days (1-60)', { params: [idParam], body: obj(['days'], { days: { type: 'integer', example: 7 } }) }) },
    '/platform/payments': { get: op('Platform', 'Every customer payment, newest first (StockFlow team only)') },
    '/platform/tenants/{id}/payments': { post: op('Platform', 'Record a bank transfer / cheque and activate the plan', { ok: 201, params: [idParam], body: { type: 'object' } }) },
    '/platform/tenants/{id}/remind': { post: op('Platform', 'Email this customer the reminder that fits their situation now (trial ending, renewal due, overdue, read-only)', { ok: 201, params: [idParam] }) },
    '/platform/emails': { get: op('Platform', 'Emails sent to customers, email server status and the automatic reminder job') },
    '/platform/audit-logs': { get: op('Platform', 'Owner actions on customer accounts, newest first', { params: [...pageQuery, { name: 'tenant', in: 'query', schema: { type: 'string' } }, { name: 'action', in: 'query', schema: { type: 'string' } }] }) },
    '/platform/reminders/run': { post: op('Platform', 'Run the automatic reminder check now instead of waiting for the timer') },
    '/platform/emails/test': { post: op('Platform', 'Send a test email to check the SMTP settings', { ok: 201, body: obj(['to'], { to: { type: 'string' } }) }) },
    '/platform/tenants/{id}/history': { get: op('Platform', 'A company\'s entitlement history, newest first', { params: [idParam, ...pageQuery] }) },
    '/platform/tenants/{id}/contract': {
      patch: op('Platform', 'Set or change a company\'s contract: agreed price per period, extra modules, limits (-1 unlimited, null = plan), start and end. 409 BELOW_USAGE unless allowBelowUsage', {
        params: [idParam],
        body: obj([], {
          number: { type: 'string' }, periodPrice: { type: 'number', nullable: true }, cycle: { type: 'string', enum: ['monthly', 'yearly'] },
          modules: { type: 'array', items: { type: 'string' } }, limits: { type: 'object', properties: limitProps('-1 unlimited, null = as the plan says') },
          startsAt: { type: 'string', format: 'date-time' }, endsAt: { type: 'string', format: 'date-time', nullable: true }, notes: { type: 'string' },
          reason: { type: 'string' }, allowBelowUsage: { type: 'boolean' },
        }),
      }),
    },
    '/platform/tenants/{id}/contract/end': { post: op('Platform', 'End the contract today: back to the plan\'s modules, limits and list price (kept for history)', { params: [idParam], body: obj([], { reason: { type: 'string' } }) }) },
    '/platform/tenants/{id}/quotes': { post: op('Platform', 'Write a quote for a company without a request (sales-led)', { ok: 201, params: [idParam], body: offerBody }) },
    '/platform/quotes': { get: op('Platform', 'Requests and quotes across companies', { params: [{ name: 'status', in: 'query', schema: { type: 'string' }, description: 'A status, or open (requested, quoted, accepted)' }, { name: 'tenant', in: 'query', schema: { type: 'string' } }] }) },
    '/platform/quotes/{id}': { get: op('Platform', 'One request or quote', { params: [idParam] }) },
    '/platform/quotes/{id}/quote': { post: op('Platform', 'Price a request, or revise a quote (the customer accepts again)', { params: [idParam], body: offerBody }) },
    '/platform/quotes/{id}/close': { post: op('Platform', 'Turn down a request, or cancel a quote', { params: [idParam], body: obj(['reason'], { reason: { type: 'string' } }) }) },
    '/platform/quotes/{id}/payments': { post: op('Platform', 'Record a bank transfer or cheque for a quote and activate it', { ok: 201, params: [idParam], body: obj(['method', 'reference'], { method: { type: 'string', enum: ['bank_transfer', 'upi', 'cheque', 'cash'] }, reference: { type: 'string' } }) }) },
    '/platform/quotes/{id}/activate': { post: op('Platform', 'Activate a quote without a payment in StockFlow (billed outside); a reason is required', { params: [idParam], body: obj(['note'], { note: { type: 'string' } }) }) },
    '/platform/price-books': {
      get: op('Platform', 'Price book versions: drafts, published, the one in force and announced ones'),
      post: op('Platform', 'Start a draft, copied from the version in force (or from)', { ok: 201, body: obj([], { from: { type: 'integer' }, notes: { type: 'string' } }) }),
    },
    '/platform/price-books/{version}': {
      get: op('Platform', 'One version in full, what it changes against the one in force, and how many companies renew at its prices', { params: [versionParamDoc] }),
      patch: op('Platform', 'Edit a draft: modules, plans, Enterprise limits, extra unit price, yearly months charged (400 PUBLISHED for a published one)', { params: [versionParamDoc], body: { type: 'object' } }),
      delete: op('Platform', 'Discard a draft', { params: [versionParamDoc] }),
    },
    '/platform/price-books/{version}/publish': { post: op('Platform', 'Publish a draft, now or from a later date. Published versions never change; subscriptions keep theirs until renewal', { params: [versionParamDoc], body: obj([], { effectiveFrom: { type: 'string', format: 'date-time' } }) }) },
    '/platform/integrations/health': { get: op('Platform', 'Integration health across companies: connections by provider and state, failures in the last 24 hours, failed webhooks, queue backlog. No error texts or business data') },

    '/audit-logs': { get: op('Reports', 'Audit trail (admin, manager)', { params: [unitQuery, ...pageQuery] }) },
  },
};
