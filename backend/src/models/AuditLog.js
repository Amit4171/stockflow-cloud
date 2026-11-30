// Who did what, when, in which unit. Written by services/auditService.js for
// every business action; read on the Audit log page. Never edited after insert.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');
const clock = require('../utils/clock');

const auditLogSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User' },
    action: { type: String, required: true },
    entity: { type: String, required: true },
    entityId: Schema.Types.ObjectId,
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit' },
    summary: { type: String, maxlength: 300 },
    metadata: Schema.Types.Mixed,
    createdAt: { type: Date, default: () => clock.now() },
  },
  { versionKey: false, collection: 'auditLogs' },
);

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ unit: 1, createdAt: -1 });
auditLogSchema.index({ entity: 1, entityId: 1 });

auditLogSchema.plugin(tenantScope);

module.exports = model('AuditLog', auditLogSchema);
