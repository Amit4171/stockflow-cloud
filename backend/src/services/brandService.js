// Brands (Stage 9): parent company -> brands -> business units.
//
// A brand groups units (and company SKUs) so the owner can see each brand's
// numbers and give people a whole brand at once. Brands are optional and can
// be added to an existing company at any time: units without a brand carry on
// exactly as before.
//
// Nothing is deleted. A brand is switched off instead; its units keep
// working, but people given the brand lose the access it gave them.

const mongoose = require('mongoose');
const {
  Brand, BusinessUnit, CompanySku, User, Inventory, SalesOrder, PurchaseOrder, JobWorkOrder,
} = require('../models');
const AppError = require('../utils/AppError');
const clock = require('../utils/clock');
const audit = require('./auditService');
const { canAccessUnit } = require('./accessService');
const { sumWarehouses, AVAILABLE } = require('../inventory/stockAggregation');
const { roundMoney } = require('../utils/numbers');

const DAY = 86400000;

// For units, SKUs and users: the brand must exist and be active. Returns the
// id to store (null clears it).
async function assertBrand(brandId, session) {
  if (brandId === null || brandId === undefined || brandId === '') return null;
  const brand = await Brand.findById(brandId).session(session || null).select('active code').lean();
  if (!brand) throw AppError.badRequest('Brand not found', 'BRAND_NOT_FOUND');
  if (!brand.active) throw AppError.badRequest(`Brand ${brand.code} is switched off`, 'BRAND_INACTIVE');
  return brand._id;
}

async function assertBrands(ids = []) {
  const unique = [...new Set(ids.map(String))];
  if (!unique.length) return [];
  const found = await Brand.find({ _id: { $in: unique }, active: true }).select('_id').lean();
  if (found.length !== unique.length) throw AppError.badRequest('One or more brands do not exist or are switched off', 'BRAND_NOT_FOUND');
  return unique;
}

async function counts(brandIds) {
  const ids = brandIds.map((id) => new mongoose.Types.ObjectId(String(id)));
  const [units, skus, users] = await Promise.all([
    BusinessUnit.aggregate([{ $match: { brand: { $in: ids } } }, { $group: { _id: '$brand', total: { $sum: 1 }, active: { $sum: { $cond: ['$active', 1, 0] } } } }]),
    CompanySku.aggregate([{ $match: { brand: { $in: ids } } }, { $group: { _id: '$brand', total: { $sum: 1 } } }]),
    User.aggregate([{ $match: { brands: { $in: ids }, active: true } }, { $unwind: '$brands' }, { $match: { brands: { $in: ids } } }, { $group: { _id: '$brands', total: { $sum: 1 } } }]),
  ]);
  const by = (rows) => new Map(rows.map((r) => [String(r._id), r]));
  return { units: by(units), skus: by(skus), users: by(users) };
}

// Everyone can list brands (they label units and SKUs on every screen).
async function listBrands(query = {}) {
  const filter = query.includeInactive ? {} : { active: true };
  const brands = await Brand.find(filter).sort({ code: 1 }).lean();
  const c = await counts(brands.map((b) => b._id));
  return brands.map((b) => ({
    ...b,
    units: c.units.get(String(b._id))?.active || 0,
    skus: c.skus.get(String(b._id))?.total || 0,
    users: c.users.get(String(b._id))?.total || 0,
  }));
}

async function getBrand(id) {
  const brand = await Brand.findById(id).lean();
  if (!brand) throw AppError.notFound('Brand');
  const [units, users, skus] = await Promise.all([
    BusinessUnit.find({ brand: brand._id }).select('code name type active').sort({ code: 1 }).lean(),
    User.find({ brands: brand._id }).select('name email role active').sort({ name: 1 }).lean(),
    CompanySku.countDocuments({ brand: brand._id }),
  ]);
  return { ...brand, units, users, skus };
}

async function createBrand(data, user) {
  const code = data.code.toUpperCase();
  if (await Brand.exists({ code })) throw AppError.conflict(`A brand with code ${code} already exists`, 'DUPLICATE_CODE');
  const brand = await Brand.create({ ...data, code, gstin: data.gstin || undefined, active: data.active !== false });
  await audit.record({ user, action: 'brand.create', entity: 'Brand', entityId: brand._id, summary: `Created brand ${brand.code} (${brand.name})` });
  return brand;
}

const EDITABLE = ['name', 'legalName', 'gstin', 'description', 'active'];

async function updateBrand(id, data, user) {
  if (data.code) throw AppError.badRequest('A brand code cannot be changed once created', 'IMMUTABLE_FIELD');
  const brand = await Brand.findById(id);
  if (!brand) throw AppError.notFound('Brand');
  for (const field of EDITABLE) {
    if (data[field] === undefined) continue;
    // An empty GSTIN clears it.
    brand[field] = field === 'gstin' && data[field] === '' ? undefined : data[field];
  }
  await brand.save();
  const note = data.active === false ? ' (switched off: people given this brand lose the access it gave them)' : '';
  await audit.record({ user, action: 'brand.update', entity: 'Brand', entityId: brand._id, summary: `Updated brand ${brand.code}${note}`, metadata: data });
  return brand;
}

// The owner's view across brands: one row per brand, plus "No brand" for
// units outside any brand. Last 30 days of sales; stock and open work now.
// Only units the user can see are counted.
async function overview(user) {
  const allUnits = await BusinessUnit.find({ active: true }).select('code name brand').lean();
  const units = allUnits.filter((u) => canAccessUnit(user, u._id));
  const ids = units.map((u) => u._id);
  const since = new Date(clock.now().getTime() - 30 * DAY);

  const [stock, lowStock, sales, openSales, openPurchases, openJobWork] = await Promise.all([
    Inventory.aggregate([{ $match: { unit: { $in: ids } } }, { $group: { _id: '$unit', value: { $sum: { $multiply: ['$quantity', '$avgCost'] } } } }]),
    Inventory.aggregate([
      { $match: { unit: { $in: ids } } },
      ...sumWarehouses(),
      { $lookup: { from: 'products', localField: 'product', foreignField: '_id', as: 'p' } },
      { $unwind: '$p' },
      { $addFields: { available: AVAILABLE } },
      { $match: { 'p.active': true, 'p.reorderLevel': { $gt: 0 }, $expr: { $lte: ['$available', '$p.reorderLevel'] } } },
      { $group: { _id: '$unit', count: { $sum: 1 } } },
    ]),
    SalesOrder.aggregate([
      { $match: { unit: { $in: ids }, status: { $in: ['dispatched', 'invoiced'] }, dispatchedAt: { $gte: since } } },
      { $group: { _id: '$unit', revenue: { $sum: '$subtotal' }, orders: { $sum: 1 } } },
    ]),
    SalesOrder.aggregate([{ $match: { unit: { $in: ids }, status: { $in: ['confirmed', 'dispatched'] } } }, { $group: { _id: '$unit', count: { $sum: 1 } } }]),
    PurchaseOrder.aggregate([{ $match: { unit: { $in: ids }, status: { $in: ['open', 'partially_received'] } } }, { $group: { _id: '$unit', count: { $sum: 1 } } }]),
    JobWorkOrder.aggregate([{ $match: { unit: { $in: ids }, status: { $in: ['open', 'at_worker', 'partially_received', 'received'] } } }, { $group: { _id: '$unit', count: { $sum: 1 } } }]),
  ]);
  const by = (rows) => new Map(rows.map((r) => [String(r._id), r]));
  const m = { stock: by(stock), low: by(lowStock), sales: by(sales), openSales: by(openSales), openPurchases: by(openPurchases), jobWork: by(openJobWork) };

  const brands = await Brand.find({ active: true }).select('code name legalName gstin').sort({ code: 1 }).lean();
  const rows = new Map(brands.map((b) => [String(b._id), { brand: b, units: [] }]));
  const unbranded = { brand: null, units: [] };
  for (const u of units) {
    const row = (u.brand && rows.get(String(u.brand))) || unbranded;
    const k = String(u._id);
    row.units.push({
      _id: u._id,
      code: u.code,
      name: u.name,
      stockValue: roundMoney(m.stock.get(k)?.value || 0),
      lowStock: m.low.get(k)?.count || 0,
      sales30: roundMoney(m.sales.get(k)?.revenue || 0),
      salesOrders30: m.sales.get(k)?.orders || 0,
      openSalesOrders: m.openSales.get(k)?.count || 0,
      openPurchaseOrders: m.openPurchases.get(k)?.count || 0,
      openJobWork: m.jobWork.get(k)?.count || 0,
    });
  }
  const total = (list, key) => list.reduce((s, u) => s + u[key], 0);
  const summarise = (row) => ({
    brand: row.brand,
    units: row.units,
    totals: {
      units: row.units.length,
      stockValue: roundMoney(total(row.units, 'stockValue')),
      lowStock: total(row.units, 'lowStock'),
      sales30: roundMoney(total(row.units, 'sales30')),
      salesOrders30: total(row.units, 'salesOrders30'),
      openSalesOrders: total(row.units, 'openSalesOrders'),
      openPurchaseOrders: total(row.units, 'openPurchaseOrders'),
      openJobWork: total(row.units, 'openJobWork'),
    },
  });
  // Brands the user can't see any unit of are left out (for non-admins);
  // admins see every active brand, even an empty one.
  const list = [...rows.values()].filter((r) => r.units.length || user.role === 'admin').map(summarise);
  if (unbranded.units.length) list.push(summarise(unbranded));
  const company = {
    units: units.length,
    stockValue: roundMoney(total(list.map((r) => r.totals), 'stockValue')),
    sales30: roundMoney(total(list.map((r) => r.totals), 'sales30')),
    lowStock: total(list.map((r) => r.totals), 'lowStock'),
  };
  return { company, brands: list };
}

module.exports = { listBrands, getBrand, createBrand, updateBrand, overview, assertBrand, assertBrands };
