// Writes one audit log entry. Called by the services after every business
// action so the company can see who did what.

const { AuditLog } = require('../models');

async function record({ user, action, entity, entityId, unit, summary, metadata, session }) {
  const entry = new AuditLog({
    user: user?._id ?? user,
    action,
    entity,
    entityId,
    unit,
    summary,
    metadata,
  });
  await entry.save({ session });
  return entry;
}

module.exports = { record };
