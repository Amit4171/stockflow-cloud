// Actions taken by the StockFlow team (platform owners) on customer accounts:
// add customer, record payment, extend trial, suspend, change modules or
// prices, send reminders. Deliberately NOT tenant-scoped - one log for the
// whole platform - and never edited or deleted after insert.

const { Schema, model } = require('mongoose');

const platformAuditLogSchema = new Schema(
  {
    actor: { type: Schema.Types.ObjectId, ref: 'User' },
    actorEmail: { type: String, required: true },
    action: { type: String, required: true }, // e.g. tenant.suspend, payment.record
    // The customer company the action was about (empty for platform-wide ones).
    tenant: { type: Schema.Types.ObjectId, ref: 'Tenant', index: true },
    summary: { type: String, required: true, maxlength: 500 },
    metadata: Schema.Types.Mixed,
    ip: String,
    requestId: String,
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false, collection: 'platformAuditLogs' },
);

platformAuditLogSchema.index({ createdAt: -1 });

module.exports = model('PlatformAuditLog', platformAuditLogSchema);
