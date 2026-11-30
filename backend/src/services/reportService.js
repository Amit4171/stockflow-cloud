// Read-only reports and the dashboard, built with MongoDB aggregations.
// The tenant plugin adds the company filter to every pipeline automatically.

const mongoose = require('mongoose');
const env = require('../config/env');
const clock = require('../utils/clock');
const {
  Inventory, Product, StockMovement, PurchaseOrder, MaterialReceipt, ProductionOrder, SalesOrder, Invoice, StockTransfer, BusinessUnit,
} = require('../models');
const { transferScope, brandScope } = require('./accessService');
const { sumWarehouses, AVAILABLE } = require('../inventory/stockAggregation');
const { roundMoney, roundQty } = require('../utils/numbers');

const tz = env.reportTimezone;
const DAY = 86400000;

function dateRange(query, field, defaultDays = 180) {
  const to = query.to ? new Date(query.to) : clock.now();
  const from = query.from ? new Date(query.from) : new Date(to.getTime() - defaultDays * DAY);
  return { [field]: { $gte: from, $lte: to } };
}

const monthKey = (field) => ({ $dateToString: { format: '%Y-%m', date: `$${field}`, timezone: tz } });

// ---------- Stock valuation ----------
async function stockValuation(query, user) {
  const match = await brandScope(user, query);
  const rows = await Inventory.aggregate([
    { $match: match },
    ...sumWarehouses(),
    { $lookup: { from: 'products', localField: 'product', foreignField: '_id', as: 'product' } },
    { $unwind: '$product' },
    ...(query.type ? [{ $match: { 'product.type': query.type } }] : []),
    { $lookup: { from: 'businessUnits', localField: 'unit', foreignField: '_id', as: 'unit' } },
    { $unwind: '$unit' },
    {
      $project: {
        unitCode: '$unit.code', unitName: '$unit.name', code: '$product.code', name: '$product.name',
        type: '$product.type', uom: '$product.uom', quantity: 1, reserved: 1, blocked: 1, avgCost: 1,
        value: { $round: [{ $multiply: ['$quantity', '$avgCost'] }, 2] },
      },
    },
    { $sort: { unitCode: 1, code: 1 } },
  ]);

  const byUnit = {};
  const byType = {};
  for (const r of rows) {
    byUnit[r.unitCode] ??= { unitCode: r.unitCode, unitName: r.unitName, items: 0, quantity: 0, value: 0 };
    byUnit[r.unitCode].items += 1;
    byUnit[r.unitCode].value += r.value;
    byType[r.type] = (byType[r.type] || 0) + r.value;
  }
  const units = Object.values(byUnit).map((u) => ({ ...u, value: roundMoney(u.value) }));

  return {
    items: rows,
    byUnit: units,
    byType: Object.entries(byType).map(([type, value]) => ({ type, value: roundMoney(value) })),
    totalValue: roundMoney(units.reduce((s, u) => s + u.value, 0)),
  };
}

// ---------- Movements summary ----------
async function movementSummary(query, user) {
  const match = { ...await brandScope(user, query), ...dateRange(query, 'occurredAt', 90) };
  return StockMovement.aggregate([
    { $match: match },
    {
      $group: {
        _id: '$type',
        count: { $sum: 1 },
        quantity: { $sum: '$quantity' },
        value: { $sum: '$value' },
      },
    },
    { $project: { _id: 0, type: '$_id', count: 1, quantity: { $round: ['$quantity', 3] }, value: { $round: ['$value', 2] } } },
    { $sort: { type: 1 } },
  ]);
}

// ---------- Manufacturing ----------
async function manufacturing(query, user) {
  const scope = await brandScope(user, query);
  const completed = { ...scope, status: 'completed', ...dateRange(query, 'completedAt') };

  const [byProduct, byMonth, consumption, statusCounts] = await Promise.all([
    ProductionOrder.aggregate([
      { $match: completed },
      { $group: { _id: '$product', orders: { $sum: 1 }, produced: { $sum: '$producedQuantity' }, cost: { $sum: '$materialCost' } } },
      { $lookup: { from: 'products', localField: '_id', foreignField: '_id', as: 'p' } },
      { $unwind: '$p' },
      { $project: { _id: 0, code: '$p.code', name: '$p.name', orders: 1, produced: 1, cost: { $round: ['$cost', 2] }, avgUnitCost: { $round: [{ $divide: ['$cost', '$produced'] }, 2] } } },
      { $sort: { produced: -1 } },
    ]),
    ProductionOrder.aggregate([
      { $match: completed },
      { $group: { _id: monthKey('completedAt'), produced: { $sum: '$producedQuantity' }, cost: { $sum: '$materialCost' }, orders: { $sum: 1 } } },
      { $project: { _id: 0, month: '$_id', produced: 1, orders: 1, cost: { $round: ['$cost', 2] } } },
      { $sort: { month: 1 } },
    ]),
    StockMovement.aggregate([
      { $match: { ...scope, type: 'PRODUCTION_CONSUMPTION', ...dateRange(query, 'occurredAt') } },
      { $group: { _id: '$product', quantity: { $sum: { $abs: '$quantity' } }, value: { $sum: { $abs: '$value' } } } },
      { $lookup: { from: 'products', localField: '_id', foreignField: '_id', as: 'p' } },
      { $unwind: '$p' },
      { $project: { _id: 0, code: '$p.code', name: '$p.name', uom: '$p.uom', quantity: { $round: ['$quantity', 3] }, value: { $round: ['$value', 2] } } },
      { $sort: { value: -1 } },
    ]),
    ProductionOrder.aggregate([{ $match: scope }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
  ]);

  return {
    byProduct,
    byMonth,
    consumption,
    statusCounts: Object.fromEntries(statusCounts.map((s) => [s._id, s.count])),
  };
}

// ---------- Purchases ----------
async function purchases(query, user) {
  const scope = await brandScope(user, query);
  const ordered = { ...scope, status: { $ne: 'cancelled' }, ...dateRange(query, 'orderDate') };

  const [byMonth, bySupplier, received, pending] = await Promise.all([
    PurchaseOrder.aggregate([
      { $match: ordered },
      { $group: { _id: monthKey('orderDate'), value: { $sum: '$subtotal' }, orders: { $sum: 1 } } },
      { $project: { _id: 0, month: '$_id', value: { $round: ['$value', 2] }, orders: 1 } },
      { $sort: { month: 1 } },
    ]),
    PurchaseOrder.aggregate([
      { $match: ordered },
      { $group: { _id: '$supplier', value: { $sum: '$subtotal' }, orders: { $sum: 1 } } },
      { $lookup: { from: 'suppliers', localField: '_id', foreignField: '_id', as: 's' } },
      { $unwind: '$s' },
      { $project: { _id: 0, code: '$s.code', name: '$s.name', value: { $round: ['$value', 2] }, orders: 1 } },
      { $sort: { value: -1 } },
    ]),
    MaterialReceipt.aggregate([
      { $match: { ...scope, ...dateRange(query, 'receivedAt') } },
      { $group: { _id: null, value: { $sum: '$totalValue' }, receipts: { $sum: 1 } } },
    ]),
    PurchaseOrder.countDocuments({ ...scope, status: { $in: ['open', 'partially_received'] } }),
  ]);

  return { byMonth, bySupplier, receivedValue: roundMoney(received[0]?.value || 0), receipts: received[0]?.receipts || 0, pendingOrders: pending };
}

// ---------- Sales ----------
async function sales(query, user) {
  const scope = await brandScope(user, query);
  const dispatched = { ...scope, status: { $in: ['dispatched', 'invoiced'] }, ...dateRange(query, 'dispatchedAt') };

  const [byMonth, byCustomer, byProduct, invoiceStatus] = await Promise.all([
    SalesOrder.aggregate([
      { $match: dispatched },
      { $unwind: '$lines' },
      {
        $group: {
          _id: monthKey('dispatchedAt'),
          revenue: { $sum: { $multiply: ['$lines.quantity', '$lines.unitPrice'] } },
          cost: { $sum: { $multiply: ['$lines.quantity', '$lines.unitCost'] } },
          orders: { $addToSet: '$_id' },
        },
      },
      { $project: { _id: 0, month: '$_id', revenue: { $round: ['$revenue', 2] }, cost: { $round: ['$cost', 2] }, margin: { $round: [{ $subtract: ['$revenue', '$cost'] }, 2] }, orders: { $size: '$orders' } } },
      { $sort: { month: 1 } },
    ]),
    SalesOrder.aggregate([
      { $match: dispatched },
      { $group: { _id: '$customer', revenue: { $sum: '$subtotal' }, orders: { $sum: 1 } } },
      { $lookup: { from: 'customers', localField: '_id', foreignField: '_id', as: 'c' } },
      { $unwind: '$c' },
      { $project: { _id: 0, code: '$c.code', name: '$c.name', revenue: { $round: ['$revenue', 2] }, orders: 1 } },
      { $sort: { revenue: -1 } },
    ]),
    SalesOrder.aggregate([
      { $match: dispatched },
      { $unwind: '$lines' },
      { $group: { _id: '$lines.product', quantity: { $sum: '$lines.quantity' }, revenue: { $sum: { $multiply: ['$lines.quantity', '$lines.unitPrice'] } }, cost: { $sum: { $multiply: ['$lines.quantity', '$lines.unitCost'] } } } },
      { $lookup: { from: 'products', localField: '_id', foreignField: '_id', as: 'p' } },
      { $unwind: '$p' },
      { $project: { _id: 0, code: '$p.code', name: '$p.name', quantity: 1, revenue: { $round: ['$revenue', 2] }, margin: { $round: [{ $subtract: ['$revenue', '$cost'] }, 2] } } },
      { $sort: { revenue: -1 } },
    ]),
    Invoice.aggregate([
      { $match: scope },
      { $group: { _id: '$status', count: { $sum: 1 }, total: { $sum: '$total' } } },
    ]),
  ]);

  return {
    byMonth,
    byCustomer,
    byProduct,
    invoices: Object.fromEntries(invoiceStatus.map((s) => [s._id, { count: s.count, total: roundMoney(s.total) }])),
  };
}

// ---------- Dashboard ----------
async function dashboard(query, user) {
  const scope = await brandScope(user, query);
  const since = new Date(clock.now().getTime() - 30 * DAY);

  const unitFilter = user.role === 'admin' ? { active: true } : { _id: { $in: user.units }, active: true };
  if (query.brand) unitFilter._id = scope.unit;
  else if (query.unit) unitFilter._id = new mongoose.Types.ObjectId(String(query.unit));
  // Transfers touching the brand's units, from either side.
  const transfers = query.brand ? { $or: [{ fromUnit: scope.unit }, { toUnit: scope.unit }] } : transferScope(user, query.unit);

  const [
    productCount, valuation, lowStockRows, purchase30, pendingPOs, sales30, outstandingSO,
    unpaid, productionStats, produced30, pendingTransfers, units, salesTrend, recentMovements,
  ] = await Promise.all([
    Product.countDocuments({ ...scope, active: true }),
    stockValuation(query, user),
    Inventory.aggregate([
      { $match: scope },
      ...sumWarehouses(),
      { $lookup: { from: 'products', localField: 'product', foreignField: '_id', as: 'product' } },
      { $unwind: '$product' },
      { $addFields: { available: AVAILABLE } },
      { $match: { 'product.active': true, 'product.reorderLevel': { $gt: 0 }, $expr: { $lte: ['$available', '$product.reorderLevel'] } } },
      { $lookup: { from: 'businessUnits', localField: 'unit', foreignField: '_id', as: 'unit' } },
      { $unwind: '$unit' },
      { $project: { available: 1, unitCode: '$unit.code', code: '$product.code', name: '$product.name', reorderLevel: '$product.reorderLevel', uom: '$product.uom' } },
      { $sort: { available: 1 } },
    ]),
    PurchaseOrder.aggregate([
      { $match: { ...scope, status: { $ne: 'cancelled' }, orderDate: { $gte: since } } },
      { $group: { _id: null, value: { $sum: '$subtotal' }, count: { $sum: 1 } } },
    ]),
    PurchaseOrder.countDocuments({ ...scope, status: { $in: ['open', 'partially_received'] } }),
    SalesOrder.aggregate([
      { $match: { ...scope, status: { $in: ['dispatched', 'invoiced'] }, dispatchedAt: { $gte: since } } },
      { $group: { _id: null, value: { $sum: '$subtotal' }, count: { $sum: 1 } } },
    ]),
    SalesOrder.countDocuments({ ...scope, status: { $in: ['confirmed', 'dispatched'] } }),
    Invoice.aggregate([{ $match: { ...scope, status: 'unpaid' } }, { $group: { _id: null, total: { $sum: '$total' }, count: { $sum: 1 } } }]),
    ProductionOrder.aggregate([{ $match: scope }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
    ProductionOrder.aggregate([
      { $match: { ...scope, status: 'completed', completedAt: { $gte: since } } },
      { $group: { _id: null, produced: { $sum: '$producedQuantity' }, orders: { $sum: 1 } } },
    ]),
    StockTransfer.countDocuments({ ...transfers, status: { $in: ['pending', 'in_transit'] } }),
    BusinessUnit.find(unitFilter).sort({ code: 1 }).lean(),
    SalesOrder.aggregate([
      { $match: { ...scope, status: { $in: ['dispatched', 'invoiced'] }, dispatchedAt: { $gte: new Date(clock.now().getTime() - 183 * DAY) } } },
      { $lookup: { from: 'businessUnits', localField: 'unit', foreignField: '_id', as: 'u' } },
      { $unwind: '$u' },
      { $group: { _id: { month: monthKey('dispatchedAt'), unit: '$u.code' }, revenue: { $sum: '$subtotal' } } },
      { $sort: { '_id.month': 1 } },
    ]),
    StockMovement.find(scope).sort({ occurredAt: -1 }).limit(8).populate('product', 'code name').populate('unit', 'code').lean(),
  ]);

  // Per-unit performance for the last 30 days.
  const unitIds = units.map((u) => u._id);
  const [salesByUnit, producedByUnit] = await Promise.all([
    SalesOrder.aggregate([
      { $match: { unit: { $in: unitIds }, status: { $in: ['dispatched', 'invoiced'] }, dispatchedAt: { $gte: since } } },
      { $group: { _id: '$unit', revenue: { $sum: '$subtotal' }, orders: { $sum: 1 } } },
    ]),
    ProductionOrder.aggregate([
      { $match: { unit: { $in: unitIds }, status: 'completed', completedAt: { $gte: since } } },
      { $group: { _id: '$unit', produced: { $sum: '$producedQuantity' } } },
    ]),
  ]);
  const lookup = (rows, id) => rows.find((r) => String(r._id) === String(id)) || {};
  const unitPerformance = units.map((u) => {
    const val = valuation.byUnit.find((v) => v.unitCode === u.code);
    return {
      unitId: u._id,
      code: u.code,
      name: u.name,
      type: u.type,
      stockValue: val?.value || 0,
      items: val?.items || 0,
      revenue30d: roundMoney(lookup(salesByUnit, u._id).revenue || 0),
      orders30d: lookup(salesByUnit, u._id).orders || 0,
      produced30d: roundQty(lookup(producedByUnit, u._id).produced || 0),
      lowStock: lowStockRows.filter((r) => r.unitCode === u.code).length,
    };
  });

  // Reshape the trend into [{ month, U1: x, U2: y }] for the chart.
  const trend = {};
  for (const row of salesTrend) {
    trend[row._id.month] ??= { month: row._id.month };
    trend[row._id.month][row._id.unit] = roundMoney(row.revenue);
  }

  const statusCount = Object.fromEntries(productionStats.map((s) => [s._id, s.count]));

  return {
    totals: {
      products: productCount,
      inventoryValue: valuation.totalValue,
      lowStockCount: lowStockRows.length,
      pendingTransfers,
    },
    purchases: { last30Days: roundMoney(purchase30[0]?.value || 0), orders30d: purchase30[0]?.count || 0, pendingOrders: pendingPOs },
    sales: {
      last30Days: roundMoney(sales30[0]?.value || 0),
      orders30d: sales30[0]?.count || 0,
      outstandingOrders: outstandingSO,
      unpaidInvoices: unpaid[0]?.count || 0,
      receivables: roundMoney(unpaid[0]?.total || 0),
    },
    manufacturing: {
      planned: statusCount.planned || 0,
      inProgress: statusCount.in_progress || 0,
      completed30d: produced30[0]?.orders || 0,
      produced30d: roundQty(produced30[0]?.produced || 0),
    },
    stockByType: valuation.byType,
    lowStock: lowStockRows.slice(0, 10),
    unitPerformance,
    salesTrend: Object.values(trend),
    recentMovements,
  };
}

module.exports = { stockValuation, movementSummary, manufacturing, purchases, sales, dashboard };
