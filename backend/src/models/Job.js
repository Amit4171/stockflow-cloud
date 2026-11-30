// Background work queue, stored in MongoDB (decision D3). Good enough for one
// or a few servers; queues/index.js is the only code that touches it, so we
// can swap in Redis/BullMQ later without changing callers.
//
// Not tenant-scoped on purpose: the worker picks jobs for every company and
// runs each one inside that company's tenant context. Screens that list jobs
// must filter by tenant themselves (queues/index.js does).

const { Schema, model } = require('mongoose');

const JOB_STATES = ['queued', 'running', 'succeeded', 'failed', 'dead'];

const jobSchema = new Schema(
  {
    type: { type: String, required: true, maxlength: 80 },
    tenant: { type: Schema.Types.ObjectId, ref: 'Tenant' },
    payload: { type: Schema.Types.Mixed, default: {} },
    state: { type: String, enum: JOB_STATES, default: 'queued' },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 5, min: 1 },
    runAt: { type: Date, required: true },
    lockedAt: Date,
    lockedBy: String,
    lastError: { type: String, maxlength: 2000 },
    result: Schema.Types.Mixed,
    finishedAt: Date,
    // While a job with this key is waiting, adding the same key again does
    // nothing - e.g. ten stock changes on one SKU become one channel push.
    dedupeKey: { type: String, maxlength: 200 },
  },
  { timestamps: true, collection: 'jobs' },
);

jobSchema.index({ state: 1, runAt: 1 });
jobSchema.index({ tenant: 1, type: 1, createdAt: -1 });
jobSchema.index({ dedupeKey: 1 }, { unique: true, partialFilterExpression: { state: 'queued', dedupeKey: { $type: 'string' } } });
// queue.isPending(): "is this work already waiting, running or retrying?"
jobSchema.index({ dedupeKey: 1, state: 1 }, { partialFilterExpression: { dedupeKey: { $exists: true } } });

module.exports = model('Job', jobSchema);
module.exports.JOB_STATES = JOB_STATES;
