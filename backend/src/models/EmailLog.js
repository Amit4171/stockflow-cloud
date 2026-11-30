// Every email we send or would send (before SMTP is set up). The unique
// `key` makes each reminder go out at most once per billing period.

const { Schema, model } = require('mongoose');

// Every email StockFlow sends to a customer - reminders, receipts, logins.
// It doubles as the "already sent?" check for automatic reminders: `key` is
// unique, so the same reminder for the same billing period can only be
// claimed once, however often the job runs or however many servers run it.
// Not tenant-scoped: only the platform owner and the reminder job read it.

const emailLogSchema = new Schema(
  {
    tenant: { type: Schema.Types.ObjectId, ref: 'Tenant', index: true },
    kind: { type: String, required: true }, // trial_3d, renew_7d, overdue, payment_received, login...
    key: { type: String }, // e.g. "<tenant>:renew_7d:2026-12-12" for automatic reminders
    to: [{ type: String, lowercase: true, trim: true }],
    subject: { type: String, required: true },
    text: { type: String, required: true },
    // sent   - handed to the email server
    // saved  - no email server set up yet, so it is only kept here
    // failed - the email server refused it (see error); the job tries again later
    status: { type: String, enum: ['queued', 'sent', 'saved', 'failed'], default: 'queued' },
    error: String,
    note: String, // why a 'saved' email did not go out
    trigger: { type: String, enum: ['auto', 'manual', 'event'], default: 'auto' },
    sentBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

emailLogSchema.index({ key: 1 }, { unique: true, partialFilterExpression: { key: { $type: 'string' } } });
emailLogSchema.index({ createdAt: -1 });

module.exports = model('EmailLog', emailLogSchema, 'email_logs');
