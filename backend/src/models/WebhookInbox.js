// Every webhook a connector receives, stored before anything is done with it.
//
// Why an inbox instead of acting inside the HTTP request:
//   - providers want a fast 200 and retry (sometimes for days) if they don't
//     get one, so the request only checks the signature and saves the body;
//   - the work runs in the job queue with retries, and a failed delivery can
//     be retried from the screen once the cause is fixed;
//   - the unique (connection, eventId) index makes a repeated delivery a
//     no-op, so a provider retrying never creates a second order.
// Bodies are kept for 30 days for troubleshooting, then removed.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const INBOX_STATUSES = ['received', 'processed', 'ignored', 'failed'];

const webhookInboxSchema = new Schema(
  {
    connection: { type: Schema.Types.ObjectId, ref: 'IntegrationConnection', required: true },
    provider: { type: String, required: true },
    // The provider's delivery or event id; a hash of the body when it has none.
    eventId: { type: String, required: true, maxlength: 200 },
    topic: { type: String, maxlength: 100 },
    status: { type: String, enum: INBOX_STATUSES, default: 'received' },
    payload: Schema.Types.Mixed,
    result: Schema.Types.Mixed,
    error: { type: String, maxlength: 1000 },
    attempts: { type: Number, default: 0 },
    receivedAt: { type: Date, default: Date.now },
    processedAt: Date,
  },
  { versionKey: false, collection: 'webhookInbox' },
);

webhookInboxSchema.index({ connection: 1, eventId: 1 }, { unique: true });
webhookInboxSchema.index({ connection: 1, receivedAt: -1 });
webhookInboxSchema.index({ receivedAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });

webhookInboxSchema.plugin(tenantScope);

module.exports = model('WebhookInbox', webhookInboxSchema);
module.exports.INBOX_STATUSES = INBOX_STATUSES;
