// Bills of materials: create (with cycle detection), list, deactivate, and
// work out the materials a production order needs.

const { BillOfMaterials, Product } = require('../models');
const AppError = require('../utils/AppError');
const { paginate } = require('../utils/pagination');
const { runInTransaction } = require('../utils/transaction');
const { roundQty } = require('../utils/numbers');
const { assertUnitAccess, unitScope } = require('./accessService');
const { loadLineProducts } = require('./lineHelpers');
const audit = require('./auditService');

const POPULATE = [
  { path: 'unit', select: 'code name' },
  { path: 'product', select: 'code name uom type' },
  { path: 'components.product', select: 'code name uom type' },
];

// Walks active BOMs below `componentIds` looking for `targetId`. Catches
// recipes like "A needs B, B needs A" before they can be saved.
async function createsCycle(targetId, componentIds, session, depth = 0) {
  if (depth > 20) throw AppError.badRequest('BOM nesting is too deep', 'BOM_TOO_DEEP');
  if (componentIds.some((id) => String(id) === String(targetId))) return true;

  const children = await BillOfMaterials.find({ product: { $in: componentIds }, active: true })
    .select('components.product')
    .session(session)
    .lean();
  const next = children.flatMap((b) => b.components.map((c) => c.product));
  if (!next.length) return false;
  return createsCycle(targetId, next, session, depth + 1);
}

async function createBom(data, user) {
  assertUnitAccess(user, data.unit);

  return runInTransaction(async (session) => {
    const output = await Product.findById(data.product).session(session);
    if (!output) throw AppError.notFound('Product');
    if (String(output.unit) !== String(data.unit)) {
      throw AppError.badRequest(`Item ${output.code} belongs to a different business unit`, 'UNIT_MISMATCH');
    }
    if (output.type === 'raw_material') {
      throw AppError.badRequest('Raw materials are purchased, not manufactured', 'INVALID_PRODUCT_TYPE');
    }

    await loadLineProducts(data.components, data.unit, session, { allowedTypes: ['raw_material', 'component'] });

    const componentIds = data.components.map((c) => c.product);
    if (await createsCycle(output._id, componentIds, session)) {
      throw AppError.badRequest('This BOM would make the item depend on itself', 'BOM_CYCLE');
    }

    const latest = await BillOfMaterials.findOne({ unit: data.unit, product: output._id })
      .sort({ version: -1 })
      .session(session);

    // A new version supersedes the old one; old versions stay for history and
    // for production orders that already reference them.
    await BillOfMaterials.updateMany({ unit: data.unit, product: output._id, active: true }, { active: false }, { session });

    const bom = new BillOfMaterials({
      unit: data.unit,
      product: output._id,
      version: (latest?.version || 0) + 1,
      outputQuantity: roundQty(data.outputQuantity ?? 1),
      components: data.components.map((c) => ({ product: c.product, quantity: roundQty(c.quantity) })),
      notes: data.notes,
      createdBy: user._id,
    });
    await bom.save({ session });

    await audit.record({ user, action: 'bom.create', entity: 'BillOfMaterials', entityId: bom._id, unit: bom.unit, summary: `BOM v${bom.version} for ${output.code}`, session });
    return bom;
  });
}

async function listBoms(query, user) {
  const filter = unitScope(user, query.unit);
  if (query.product) filter.product = query.product;
  if (query.active !== undefined) filter.active = query.active;
  return paginate(BillOfMaterials, filter, query, { sort: { updatedAt: -1 }, populate: POPULATE });
}

async function getBom(id, user) {
  const bom = await BillOfMaterials.findById(id).populate(POPULATE).lean();
  if (!bom) throw AppError.notFound('Bill of materials');
  assertUnitAccess(user, bom.unit._id);
  return bom;
}

async function deactivateBom(id, user) {
  const bom = await BillOfMaterials.findById(id);
  if (!bom) throw AppError.notFound('Bill of materials');
  assertUnitAccess(user, bom.unit);
  bom.active = false;
  await bom.save();
  await audit.record({ user, action: 'bom.deactivate', entity: 'BillOfMaterials', entityId: bom._id, unit: bom.unit, summary: `BOM v${bom.version} deactivated` });
  return bom;
}

// Materials needed to produce `quantity` finished units with this recipe.
function requiredMaterials(bom, quantity) {
  const runs = quantity / bom.outputQuantity;
  return bom.components.map((c) => ({ product: c.product, requiredQuantity: roundQty(c.quantity * runs) }));
}

module.exports = { createBom, listBoms, getBom, deactivateBom, requiredMaterials, createsCycle };
