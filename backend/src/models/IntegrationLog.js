// Sync history for every integration: what was sent or received, when, and
// whether it worked. This is the "sync log" screen and the first place to
// look when a customer says "Tally didn't get my sale". Kept 90 days.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const integrationLogSchema = new Schema(
  {
    connection: { type: Schema.Types.ObjectId, ref: 'IntegrationConnection', required: true },
    provider: { type: String, required: true },
    action: { type: String, required: true, maxlength: 60 }, // pair, masters, stock_read, post, ...
    status: { type: String, enum: ['ok', 'warning', 'error'], default: 'ok' },
    message: { type: String, maxlength: 500 },
    count: Number,
    details: Schema.Types.Mixed,
    user: { type: Schema.Types.ObjectId, ref: 'User' },
    createdAt: { type: Date, default: Date.now },
  },
  { versionKey: false, collection: 'integrationLogs' },
);

integrationLogSchema.index({ connection: 1, createdAt: -1 });
integrationLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });

integrationLogSchema.plugin(tenantScope);

module.exports = model('IntegrationLog', integrationLogSchema);
