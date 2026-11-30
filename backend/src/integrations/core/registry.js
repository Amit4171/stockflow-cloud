// The list of connectors StockFlow knows about, and what each can do.
//
// Each connector registers one definition (integrations/<provider>/index.js).
// The Control Centre, the sync engine and the webhook receiver read
// everything from here, so adding a connector never means editing them.
//
// A definition:
//   id, label, category ('accounting' | 'marketplace' | 'storefront' | 'messaging')
//   kind          'bridge' - a program on the customer's PC calls us (Tally)
//                 'api'    - we call the provider's API (Shopify, Amazon...)
//   description   one sentence for the "Add connection" list
//   modes         which of simulated / sandbox / live it supports
//   capabilities  tasks the sync engine may run: 'items', 'stock_push',
//                 'orders', 'messages'; plus 'webhooks' if it accepts them
//   schedule      default minutes between automatic runs, per task
//   credentialFields [{ key, label, help, secret, requiredIn: [modes] }]
//   settingsFields   [{ key, label, type: 'text'|'number'|'boolean'|'select', options, help,
//                      clean(value) -> stored value; throws Error with a message
//                      for the person when the value is not acceptable }]
//   module        plan module the connector needs (config/pricing.js); a
//                 connection can only be added when the plan includes it
//   presentExtra(conn) -> extra non-secret values for the connection screen
//                 (WhatsApp's webhook verify token)
//   registerJobs() / scheduleDue(now) - a connector's own background jobs,
//                 registered and scheduled by core/scheduler.js with the rest
//   offWhenLive   setting keys switched off when a connection starts in or
//                 moves to Live (default: stockPushEnabled / orderImportEnabled
//                 for connectors that have those tasks)
//   prepareSettings(next, before, now) -> settings to save, with anything the
//                 connector derives from a change (not shown as a field)
//   afterTest({ conn, def, client }) -> { message, details } - more work
//                 after a passing connection test (WhatsApp reads templates)
//   defaultSettings  settings a new connection starts with
//   accountLabel  what `external.account` means ("Shop domain", "Seller ID")
//   allocationChannel  which Channel stock column (ChannelAllocation) applies
//   orderChannel       ChannelOrder.channel for orders it brings in
//   itemMatch     { field, by } - see core/items.js
//   liveRequirements  plain-English list of what a live connection needs
//   docs          path of the setup guide in docs/
//   simulator     true (or { listingId(n), orderId(no), encodeWebhook }) when
//                 Simulated mode uses the shared pretend shop
//                 (core/simulator.js): createClient returns
//                 simulator.createClient(ctx, def) in that mode, and the
//                 Simulator panel / POST /integrations/:id/simulate work
//   itemLookup    'by_sku' when the provider cannot list listings and must
//                 be asked about StockFlow's own SKUs (Flipkart)
//   configurationNeeds({ has, mode, account }) -> [labels still missing],
//                 for connectors with more than one way to authenticate
//   oauth         "Connect with ..." through the provider's own consent
//                 screen (core/oauth.js):
//       { label, appMissing(mode) -> [env var names not set],
//         authorizeUrl({ state, redirectUri, mode, account, settings }),
//         exchange({ query, redirectUri, mode, account, http })
//           -> { credentials, account?, refreshExpiresAt? },
//         loginStep?  (Amazon's extra log-in hop),
//         fillsAccount? (true when the provider names the account on the way
//                       back, so it is not asked for up front) }
//   createClient(ctx) -> object with the provider calls (api kind only):
//       testConnection(), fetchItems(opts), pushStock(updates), fetchOrders({ since }),
//       verifyWebhook({ headers, rawBody }), parseWebhook({ headers, body }),
//       registerWebhooks(url), handleWebhook(parsed), sendMessage(...)
//       - each only if supported.

const AppError = require('../../utils/AppError');

const providers = new Map();

const CAPABILITIES = ['items', 'stock_push', 'orders', 'messages', 'webhooks'];

function register(def) {
  if (!def?.id || !def.label || !['bridge', 'api'].includes(def.kind)) {
    throw new Error(`Connector definition is missing id, label or kind: ${JSON.stringify(def?.id)}`);
  }
  const unknown = (def.capabilities || []).filter((c) => !CAPABILITIES.includes(c));
  if (unknown.length) throw new Error(`Connector ${def.id} has unknown capabilities: ${unknown.join(', ')}`);
  if (def.kind === 'api' && typeof def.createClient !== 'function') throw new Error(`Connector ${def.id} needs createClient()`);
  const full = {
    modes: ['simulated'], capabilities: [], schedule: {}, credentialFields: [], settingsFields: [], defaultSettings: {}, liveRequirements: [], ...def,
  };
  providers.set(def.id, full);
  return full;
}

function has(id) {
  return providers.has(id);
}

function get(id) {
  const def = providers.get(id);
  if (!def) throw AppError.badRequest(`StockFlow has no connector called "${id}"`, 'UNKNOWN_PROVIDER');
  return def;
}

function supports(id, capability) {
  return Boolean(providers.get(id)?.capabilities.includes(capability));
}

// Safe for the browser: functions and internals left out.
function describe(def) {
  return {
    id: def.id,
    label: def.label,
    category: def.category,
    kind: def.kind,
    description: def.description,
    modes: def.modes,
    capabilities: def.capabilities,
    schedule: def.schedule,
    credentialFields: def.credentialFields.map(({ key, label, help, secret = true, requiredIn = [] }) => ({ key, label, help, secret, requiredIn })),
    settingsFields: def.settingsFields,
    accountLabel: def.accountLabel,
    liveRequirements: def.liveRequirements,
    docs: def.docs,
    simulator: Boolean(def.simulator),
    module: def.module || null,
    oauth: def.oauth
      // Only whether the button can work; which server settings are missing
      // is for the operator (docs, server log), not for customers.
      ? { label: def.oauth.label, availableIn: ['sandbox', 'live'].filter((m) => def.modes.includes(m) && def.oauth.appMissing(m).length === 0) }
      : null,
  };
}

function catalogue() {
  return [...providers.values()].map(describe);
}

// Tests swap a connector for a fake and put the real one back afterwards.
function replaceForTest(id, def) {
  if (process.env.NODE_ENV !== 'test') throw new Error('replaceForTest is only for the test suite');
  const before = providers.get(id);
  if (def) register({ ...def, id });
  else providers.delete(id);
  return () => (before ? providers.set(id, before) : providers.delete(id));
}

module.exports = { register, has, get, supports, describe, catalogue, replaceForTest, CAPABILITIES };
