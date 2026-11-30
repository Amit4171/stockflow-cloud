// Items: create (with an automatic code), list, update, and find the same
// item in other units.

const { Product, BusinessUnit, Inventory, Supplier } = require('../models');
const AppError = require('../utils/AppError');
const { paginate } = require('../utils/pagination');
const { runInTransaction } = require('../utils/transaction');
const { escapeRegex, toCatalogKey } = require('../utils/text');
const { assertUnitAccess, unitScope } = require('./accessService');
const { nextItemCode } = require('./numberingService');
const { sumWarehouses, labelWarehouses } = require('../inventory/stockAggregation');
const { ensureInventoryRow } = require('../inventory/inventoryService');
const { ensureSku } = require('./companySkuService');
const audit = require('./auditService');

const DEFAULT_PREFIX = { raw_material: 'R', component: 'C', finished_good: 'P' };

function derivePrefix(data) {
  if (data.codePrefix) return data.codePrefix.toUpperCase();
  const fromCategory = (data.category || '').replace(/[^A-Za-z]/g, '').charAt(0).toUpperCase();
  return fromCategory || DEFAULT_PREFIX[data.type];
}

async function createProduct(data, user) {
  assertUnitAccess(user, data.unit);

  const unit = await BusinessUnit.findById(data.unit);
  if (!unit || !unit.active) throw AppError.badRequest('Business unit not found or inactive');
  if (data.preferredSupplier && !(await Supplier.exists({ _id: data.preferredSupplier }))) {
    throw AppError.badRequest('Preferred supplier not found');
  }

  const prefix = derivePrefix(data);
  const catalogKey = data.catalogKey ? toCatalogKey(data.catalogKey) : toCatalogKey(data.name);

  return runInTransaction(async (session) => {
    const code = data.code ? data.code.toUpperCase() : await nextItemCode(unit, prefix, session);

    const product = new Product({ ...data, unit: unit._id, code, codePrefix: prefix, catalogKey });
    await product.save({ session });

    // Every item gets a zero-balance stock row in the unit's default warehouse
    // immediately, so inventory lists and low-stock checks see it before the
    // first receipt.
    await ensureInventoryRow(unit._id, product._id, session);
    // ...and a company SKU for its catalog key (D2).
    await ensureSku({ code: catalogKey, name: product.name, uom: product.uom, category: product.category }, session);

    await audit.record({
      user, action: 'product.create', entity: 'Product', entityId: product._id, unit: unit._id,
      summary: `Created ${product.code} ${product.name}`, session,
    });
    return product;
  });
}

async function listProducts(query, user) {
  const filter = unitScope(user, query.unit);
  if (query.type) filter.type = query.type;
  if (query.active !== undefined) filter.active = query.active;
  if (query.catalogKey) filter.catalogKey = toCatalogKey(query.catalogKey);
  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search), 'i');
    filter.$or = [{ name: rx }, { code: rx }, { catalogKey: rx }];
  }
  return paginate(Product, filter, query, {
    sort: { code: 1 },
    populate: [{ path: 'unit', select: 'code name' }, { path: 'preferredSupplier', select: 'code name' }],
  });
}

async function getProduct(id, user) {
  const product = await Product.findById(id)
    .populate('unit', 'code name')
    .populate('preferredSupplier', 'code name')
    .lean();
  if (!product) throw AppError.notFound('Product');
  assertUnitAccess(user, product.unit._id);

  // Stock is kept per warehouse; the item page shows the unit total plus the split.
  const [row] = await Inventory.aggregate([{ $match: { product: product._id } }, ...sumWarehouses(), ...labelWarehouses()]);
  const stock = row ? { ...row, available: Math.round((row.quantity - row.reserved - (row.blocked || 0)) * 1000) / 1000 } : null;
  return { ...product, stock };
}

// Same catalog item in the other units, e.g. U1-F001 <-> U2-F001.
async function getEquivalents(id, user) {
  const product = await Product.findById(id).lean();
  if (!product) throw AppError.notFound('Product');
  assertUnitAccess(user, product.unit);
  if (!product.catalogKey) return [];

  return Product.find({ catalogKey: product.catalogKey, _id: { $ne: product._id }, ...unitScope(user) })
    .populate('unit', 'code name')
    .select('code name unit type active')
    .lean();
}

const EDITABLE = ['name', 'description', 'category', 'catalogKey', 'uom', 'costPrice', 'sellingPrice', 'reorderLevel', 'reorderQuantity', 'preferredSupplier', 'active'];

async function updateProduct(id, data, user) {
  const product = await Product.findById(id);
  if (!product) throw AppError.notFound('Product');
  assertUnitAccess(user, product.unit);

  if (data.unit || data.code || data.type) {
    throw AppError.badRequest('Unit, code and type cannot be changed after an item is created', 'IMMUTABLE_FIELD');
  }

  for (const field of EDITABLE) {
    if (data[field] !== undefined) product[field] = data[field];
  }
  if (data.catalogKey) product.catalogKey = toCatalogKey(data.catalogKey);
  await product.save();
  if (data.catalogKey) await ensureSku({ code: product.catalogKey, name: product.name, uom: product.uom, category: product.category });

  await audit.record({ user, action: 'product.update', entity: 'Product', entityId: product._id, unit: product.unit, summary: `Updated ${product.code}`, metadata: data });
  return product;
}

module.exports = { createProduct, listProducts, getProduct, getEquivalents, updateProduct, derivePrefix };
