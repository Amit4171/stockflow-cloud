// HTTP layer for the Stage 3 stock engine pieces: channel availability, stock
// rules, channel orders, stock checks (reconciliation) and the job queue.

const channelOrders = require('../inventory/channelOrderService');
const { channelAvailability } = require('../inventory/availabilityService');
const stockPolicy = require('../inventory/stockPolicy');
const reconciliation = require('../inventory/reconciliationService');
const queue = require('../queues');
const audit = require('../services/auditService');
const sales = require('../services/salesService');
const { unitScope, assertUnitAccess } = require('../services/accessService');
const { currentTenant } = require('../security/tenantContext');

// A duplicate (same channel order id or event id) answers 200 with the stored
// order instead of 201, so callers can tell nothing new happened.
const orderReply = (res, { order, duplicate, short }, created = false) =>
  res.status(duplicate ? 200 : created ? 201 : 200).json({ data: order, duplicate, ...(short && { short: true }) });

module.exports = {
  availability: async (req, res) => {
    const { unit, sku } = req.valid.query;
    if (unit) assertUnitAccess(req.user, unit);
    // Non-admins without a unit filter only see their own units.
    const scope = unit ? null : unitScope(req.user);
    const rows = await channelAvailability({ unit: scope?.unit ? scope.unit.$in : unit, sku });
    res.json({ data: rows });
  },

  getPolicy: async (_req, res) => res.json({ data: await stockPolicy.forTenant() }),
  updatePolicy: async (req, res) => {
    const before = await stockPolicy.forTenant();
    const after = await stockPolicy.update(req.valid.body);
    await audit.record({ user: req.user, action: 'settings.stock_policy', entity: 'Tenant', entityId: currentTenant(), summary: 'Stock rules changed', metadata: { before, after } });
    // Switching the sales rule brings open orders in line with it.
    const salesOrders = before.salesReservation !== after.salesReservation
      ? await sales.applyReservationPolicy(after.salesReservation, req.user)
      : undefined;
    res.json({ data: after, ...(salesOrders && { salesOrders }) });
  },

  listChannelOrders: async (req, res) => res.json(await channelOrders.listChannelOrders(req.valid.query, req.user)),
  getChannelOrder: async (req, res) => res.json({ data: await channelOrders.getChannelOrder(req.valid.params.id, req.user) }),
  ingestChannelOrder: async (req, res) => orderReply(res, await channelOrders.ingestOrder(req.valid.body, req.user), true),
  dispatchChannelOrder: async (req, res) => orderReply(res, await channelOrders.dispatchOrder({ id: req.valid.params.id }, req.valid.body, req.user)),
  cancelChannelOrder: async (req, res) => orderReply(res, await channelOrders.cancelOrder({ id: req.valid.params.id }, req.valid.body, req.user)),
  returnChannelOrder: async (req, res) => orderReply(res, await channelOrders.returnOrder({ id: req.valid.params.id }, req.valid.body, req.user)),

  runCheck: async (req, res) => {
    if (req.valid.body.unit) assertUnitAccess(req.user, req.valid.body.unit);
    else if (req.user.role !== 'admin') req.valid.body.unit = req.user.units?.[0]?._id ?? req.user.units?.[0];
    res.status(201).json({ data: await reconciliation.runCheck({ unit: req.valid.body.unit }, req.user) });
  },
  listRuns: async (req, res) => {
    if (req.valid.query.unit) assertUnitAccess(req.user, req.valid.query.unit);
    const runs = await reconciliation.listRuns(req.valid.query);
    res.json({ data: req.user.role === 'admin' ? runs : runs.filter((r) => r.unit && (req.user.units || []).some((u) => String(u._id ?? u) === String(r.unit))) });
  },
  getRun: async (req, res) => {
    const run = await reconciliation.getRun(req.valid.params.id);
    if (run.unit) assertUnitAccess(req.user, run.unit);
    else if (req.user.role !== 'admin') assertUnitAccess(req.user, null);
    res.json({ data: run });
  },
  fixRun: async (req, res) => res.json({ data: await reconciliation.fixRun(req.valid.params.id, req.user) }),

  listJobs: async (req, res) => res.json({ data: await queue.listForTenant(currentTenant(), req.valid.query), worker: queue.status() }),
  retryJob: async (req, res) => res.json({ data: await queue.retry(req.valid.params.id, currentTenant()) }),
};
