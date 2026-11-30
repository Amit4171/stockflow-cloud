// Remembers the answer to a request sent with an Idempotency-Key header, so a
// client that retries (timeout, flaky network, a webhook redelivery) gets the
// same answer back instead of creating a second order or a second movement.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const idempotencyRecordSchema = new Schema(
  {
    key: { type: String, required: true, maxlength: 200 },
    // METHOD + path, so one key can't be replayed against a different endpoint.
    scope: { type: String, required: true, maxlength: 200 },
    // Hash of the body: same key with a different body is a client bug.
    requestHash: { type: String, required: true },
    state: { type: String, enum: ['in_progress', 'done'], default: 'in_progress' },
    statusCode: Number,
    body: Schema.Types.Mixed,
    user: { type: Schema.Types.ObjectId, ref: 'User' },
    // Mongo removes records a day after they were made.
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true, collection: 'idempotencyRecords' },
);

idempotencyRecordSchema.index({ tenant: 1, scope: 1, key: 1 }, { unique: true });
idempotencyRecordSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

idempotencyRecordSchema.plugin(tenantScope);

module.exports = model('IdempotencyRecord', idempotencyRecordSchema);
