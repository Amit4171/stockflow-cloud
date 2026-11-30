// Writes and reads the platform owners' audit log (models/PlatformAuditLog.js).
// Every owner action goes through `audited()` in the billing controller, so a
// new owner endpoint gets logged by wrapping it - no copy-pasted logging.

const { PlatformAuditLog } = require('../models');
const { paginate } = require('../utils/pagination');

async function record(req, { action, tenant, summary, metadata }) {
  return PlatformAuditLog.create({
    actor: req.user?._id,
    actorEmail: req.user?.email || 'system',
    action,
    tenant,
    summary,
    metadata,
    ip: req.ip,
    requestId: req.id,
  });
}

async function list(query = {}) {
  const filter = {};
  if (query.tenant) filter.tenant = query.tenant;
  if (query.action) filter.action = query.action;
  // _id breaks ties between entries written in the same millisecond.
  return paginate(PlatformAuditLog, filter, query, { sort: { createdAt: -1, _id: -1 }, populate: { path: 'tenant', select: 'name' } });
}

module.exports = { record, list };
