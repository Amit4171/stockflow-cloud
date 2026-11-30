// Ids of payment webhooks already handled. Razorpay may deliver the same
// event more than once; this table makes sure we act on it only once.

const { Schema, model } = require('mongoose');

// Razorpay may deliver the same webhook more than once (and out of order).
// Inserting the event id here first makes processing idempotent: the second
// delivery hits the unique _id and is acknowledged without doing anything.
const webhookEventSchema = new Schema(
  {
    _id: String,
    event: String,
    receivedAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 30 },
  },
  { versionKey: false, collection: 'webhookEvents' },
);

module.exports = model('WebhookEvent', webhookEventSchema);
