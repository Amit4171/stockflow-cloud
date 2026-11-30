// HTTP layer for the dashboard, the five reports and the audit log.

const reports = require('../services/reportService');
const { AuditLog } = require('../models');
const { paginate } = require('../utils/pagination');
const { unitScope } = require('../services/accessService');

module.exports = {
  dashboard: async (req, res) => res.json({ data: await reports.dashboard(req.valid.query, req.user) }),
  stock: async (req, res) => res.json({ data: await reports.stockValuation(req.valid.query, req.user) }),
  movements: async (req, res) => res.json({ data: await reports.movementSummary(req.valid.query, req.user) }),
  manufacturing: async (req, res) => res.json({ data: await reports.manufacturing(req.valid.query, req.user) }),
  purchases: async (req, res) => res.json({ data: await reports.purchases(req.valid.query, req.user) }),
  sales: async (req, res) => res.json({ data: await reports.sales(req.valid.query, req.user) }),

  auditLogs: async (req, res) => {
    const { unit, entity, action } = req.valid.query;
    // Managers see their units' entries; admins see everything incl. global ones.
    const filter = req.user.role === 'admin' && !unit ? {} : unitScope(req.user, unit);
    if (entity) filter.entity = entity;
    if (action) filter.action = new RegExp(`^${action.replace(/[^a-z.]/gi, '')}`);
    res.json(await paginate(AuditLog, filter, req.valid.query, {
      sort: { createdAt: -1 },
      populate: [{ path: 'user', select: 'name email' }, { path: 'unit', select: 'code' }],
    }));
  },
};
