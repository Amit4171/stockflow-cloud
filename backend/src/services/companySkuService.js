// Company SKUs (decision D2): one code per "thing we sell", shared by all
// business units and, later, by Tally and the marketplaces.
//
// An item belongs to a SKU when the item's catalogKey equals the SKU code, so
// the link is edited on the item (the "Catalog key / company SKU" field).
// Every item create/update makes sure its SKU exists, which means no item is
// ever without one.
//
// Stock shown for a SKU is the sum over linked items in the units the user can
// see - a manager of one unit doesn't see the other unit's numbers.

const { CompanySku, Product, Inventory } = require('../models');
const AppError = require('../utils/AppError');
const { escapeRegex, toCatalogKey } = require('../utils/text');
const { pageOptions } = require('../utils/pagination');
const { unitScope } = require('./accessService');
const { sumWarehouses, labelWarehouses } = require('../inventory/stockAggregation');
const audit = require('./auditService');
const { assertBrand } = require('./brandService');

// Upsert used by productService. Only fills in a new SKU; never overwrites a
// name someone already edited.
async function ensureSku({ code, name, uom, category }, session) {
  const key = toCatalogKey(code);
  if (!key) return null;
  return CompanySku.findOneAndUpdate(
    { code: key },
    { $setOnInsert: { name: name || key, uom: uom || 'pcs', category, active: true } },
    { upsert: true, new: true, session, setDefaultsOnInsert: true },
  );
}

// Items + stock for a set of SKU codes, limited to the user's units.
async function itemsFor(codes, user) {
  if (!codes.length) return new Map();
  const products = await Product.find({ catalogKey: { $in: codes }, ...unitScope(user) })
    .populate('unit', 'code name')
    .select('code name unit type uom catalogKey active sellingPrice')
    .lean();
  const stockRows = products.length
    ? await Inventory.aggregate([{ $match: { product: { $in: products.map((p) => p._id) } } }, ...sumWarehouses(), ...labelWarehouses()])
    : [];
  const stockOf = new Map(stockRows.map((r) => [String(r.product), r]));

  const byCode = new Map();
  for (const p of products) {
    const s = stockOf.get(String(p._id));
    const quantity = s ? s.quantity : 0;
    const reserved = s ? s.reserved : 0;
    const blocked = s ? s.blocked : 0;
    const safetyStock = s ? s.safetyStock : 0;
    const available = Math.round((quantity - reserved - blocked) * 1000) / 1000;
    const entry = {
      product: { _id: p._id, code: p.code, name: p.name, type: p.type, uom: p.uom, active: p.active },
      unit: p.unit,
      quantity,
      reserved,
      blocked,
      safetyStock,
      available,
      sellable: Math.max(0, Math.round((available - safetyStock) * 1000) / 1000),
      warehouses: s ? s.warehouses : [],
    };
    if (!byCode.has(p.catalogKey)) byCode.set(p.catalogKey, []);
    byCode.get(p.catalogKey).push(entry);
  }
  return byCode;
}

function totalsOf(items) {
  const sum = (k) => Math.round(items.reduce((s, i) => s + i[k], 0) * 1000) / 1000;
  return { items: items.length, quantity: sum('quantity'), reserved: sum('reserved'), blocked: sum('blocked'), safetyStock: sum('safetyStock'), available: sum('available'), sellable: sum('sellable') };
}

async function listSkus(query, user) {
  const { page, limit, skip } = pageOptions(query);
  const filter = {};
  if (!query.includeInactive) filter.active = true;
  if (query.brand === 'none') filter.brand = null;
  else if (query.brand) filter.brand = query.brand;
  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search), 'i');
    filter.$or = [{ code: rx }, { name: rx }, { barcode: rx }];
  }
  const [rows, total] = await Promise.all([
    CompanySku.find(filter).populate('brand', 'code name').sort({ code: 1 }).skip(skip).limit(limit).lean(),
    CompanySku.countDocuments(filter),
  ]);
  const items = await itemsFor(rows.map((r) => r.code), user);
  return {
    data: rows.map((r) => {
      const linked = items.get(r.code) || [];
      return { ...r, items: linked, totals: totalsOf(linked) };
    }),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
}

async function getSku(id, user) {
  const sku = await CompanySku.findById(id).lean();
  if (!sku) throw AppError.notFound('Company SKU');
  const linked = (await itemsFor([sku.code], user)).get(sku.code) || [];
  return { ...sku, items: linked, totals: totalsOf(linked) };
}

async function createSku(data, user) {
  const code = toCatalogKey(data.code);
  if (!code) throw AppError.badRequest('SKU code needs at least one letter or digit');
  if (await CompanySku.exists({ code })) throw AppError.conflict(`Company SKU ${code} already exists`, 'DUPLICATE_CODE');
  if (data.barcode && (await CompanySku.exists({ barcode: data.barcode }))) {
    throw AppError.conflict(`Barcode ${data.barcode} is already used by another SKU`, 'DUPLICATE_BARCODE');
  }
  const sku = await CompanySku.create({ ...data, code, brand: (await assertBrand(data.brand)) || undefined });
  await audit.record({ user, action: 'sku.create', entity: 'CompanySku', entityId: sku._id, summary: `Created company SKU ${code}` });
  return sku;
}

const EDITABLE = ['name', 'uom', 'category', 'barcode', 'description', 'active'];

async function updateSku(id, data, user) {
  // The code is the link to items (and later to marketplace listings);
  // changing it would silently unlink everything.
  if (data.code) throw AppError.badRequest('SKU code cannot be changed. Create a new SKU and re-link the items instead.', 'IMMUTABLE_FIELD');
  const sku = await CompanySku.findById(id);
  if (!sku) throw AppError.notFound('Company SKU');
  if (data.barcode && data.barcode !== sku.barcode && (await CompanySku.exists({ barcode: data.barcode, _id: { $ne: sku._id } }))) {
    throw AppError.conflict(`Barcode ${data.barcode} is already used by another SKU`, 'DUPLICATE_BARCODE');
  }
  for (const field of EDITABLE) if (data[field] !== undefined) sku[field] = data[field];
  if (data.brand !== undefined) sku.brand = (await assertBrand(data.brand)) || undefined;
  await sku.save();
  await audit.record({ user, action: 'sku.update', entity: 'CompanySku', entityId: sku._id, summary: `Updated company SKU ${sku.code}`, metadata: data });
  return sku;
}

module.exports = { ensureSku, listSkus, getSku, createSku, updateSku };
