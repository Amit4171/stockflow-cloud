// One connection from a company to an outside system: a Tally company (via
// the Tally Bridge), a Shopify shop, an Amazon or Flipkart seller account, a
// WhatsApp number. Generic on purpose - Stages 5 to 8 all use it, and the
// Integration Control Centre lists them in one place.
//
// Secrets never sit here in plain text:
//   - `credentials` values are AES-256-GCM encrypted (security/crypto.js)
//   - the Tally Bridge token and pairing code are stored as SHA-256 hashes
//     only; the bridge keeps the token, we can only check it.
//
// `status` is what we last know; services/presentation work out "offline"
// from `health.lastSeenAt` when showing it, so a dead bridge doesn't need a
// job to mark it offline.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const PROVIDERS = ['tally', 'shopify', 'amazon', 'flipkart', 'whatsapp'];
const STATUSES = ['pending_configuration', 'awaiting_bridge', 'connected', 'error', 'disabled'];
// simulated: talking to our own simulator or mock; sandbox: the provider's
// official test system; live: real account with real data.
const MODES = ['simulated', 'sandbox', 'live'];

const integrationConnectionSchema = new Schema(
  {
    provider: { type: String, enum: PROVIDERS, required: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    units: [{ type: Schema.Types.ObjectId, ref: 'BusinessUnit' }],
    status: { type: String, enum: STATUSES, default: 'pending_configuration' },
    mode: { type: String, enum: MODES },
    enabled: { type: Boolean, default: true },
    // Provider settings (voucher types, godown map, sync intervals...).
    settings: { type: Schema.Types.Mixed, default: () => ({}) },
    // Encrypted values only, e.g. { accessToken: 'v1:...' }.
    credentials: { type: Schema.Types.Mixed, default: () => ({}) },
    external: {
      account: { type: String, trim: true, maxlength: 160 }, // Tally company name, shop domain, seller id...
    },
    health: {
      lastSeenAt: Date,
      lastSuccessAt: Date,
      lastErrorAt: Date,
      lastError: { type: String, maxlength: 500 },
      consecutiveFailures: { type: Number, default: 0 },
    },
    // "Connect with ..." (OAuth) for API connectors. stateHash is the hash of
    // the one-time value sent to the provider; it is cleared as soon as the
    // provider sends the person back, whatever the outcome.
    oauth: {
      stateHash: String,
      startedAt: Date,
      startedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      connectedAt: Date,
      connectedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      // When the provider's authorisation runs out (Flipkart: 180 days);
      // the screen asks for a reconnect before then.
      refreshExpiresAt: Date,
    },
    // Tally Bridge only.
    bridge: {
      tokenHash: String,
      tokenIssuedAt: Date,
      pairingCodeHash: String,
      pairingExpiresAt: Date,
      machineName: { type: String, maxlength: 100 },
      bridgeVersion: { type: String, maxlength: 40 },
      tallyProduct: { type: String, maxlength: 80 },
      tallyVersion: { type: String, maxlength: 80 },
      tallyReachable: Boolean,
      tallyCompanies: [String],
      commands: [String], // asked from the screen, picked up on the next heartbeat
      lastMastersAt: Date,
      lastStockReadAt: Date,
    },
    // Movements created before this moment are history that Tally already
    // has; only later ones are posted. Never moved earlier silently.
    postFrom: Date,
    // The exact starting point in the ledger. ObjectIds only carry whole
    // seconds, so "from the moment of connecting" is pinned with an id made
    // at that moment (ids made earlier by this server sort before it).
    // Cleared when someone picks a post-from date by hand.
    postFromId: Schema.Types.ObjectId,
    outboxCheckedAt: Date,
    // API connectors (Shopify, Amazon, Flipkart, WhatsApp) - see
    // integrations/core/syncEngine.js.
    // Per task ("items", "stock_push", "orders", ...): { lastRunAt, lastOkAt,
    // lastError, lastCount }. Shown on the Control Centre.
    sync: { type: Schema.Types.Mixed, default: () => ({}) },
    // Where each pull got to (e.g. { ordersUpdatedAfter: ISO date }), so the
    // next run asks only for what changed.
    cursors: { type: Schema.Types.Mixed, default: () => ({}) },
    // Random part of this connection's webhook address
    // (/api/webhooks/<provider>/<key>). Not a secret by itself - every
    // delivery must also pass the provider's signature check - but it keeps
    // strangers from filling the inbox by guessing addresses.
    webhookKey: { type: String, maxlength: 64 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, collection: 'integrationConnections' },
);

integrationConnectionSchema.index({ provider: 1, createdAt: 1 });
// Looked up without a tenant (the bridge proves who it is with the token).
integrationConnectionSchema.index({ 'bridge.tokenHash': 1 }, { unique: true, partialFilterExpression: { 'bridge.tokenHash': { $type: 'string' } } });
integrationConnectionSchema.index({ webhookKey: 1 }, { unique: true, partialFilterExpression: { webhookKey: { $type: 'string' } } });
integrationConnectionSchema.index({ 'bridge.pairingCodeHash': 1 }, { partialFilterExpression: { 'bridge.pairingCodeHash': { $type: 'string' } } });

integrationConnectionSchema.plugin(tenantScope);

module.exports = model('IntegrationConnection', integrationConnectionSchema);
module.exports.PROVIDERS = PROVIDERS;
module.exports.STATUSES = STATUSES;
module.exports.MODES = MODES;
