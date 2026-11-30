// Production orders: plan, start (reserve materials), complete (consume
// materials, add finished goods at actual cost) and cancel (release).

const { ProductionOrder, BillOfMaterials, BusinessUnit } = require('../models');
const AppError = require('../utils/AppError');
const clock = require('../utils/clock');
const { paginate } = require('../utils/pagination');
const { runInTransaction } = require('../utils/transaction');
const { roundMoney, roundQty, roundTo, EPSILON } = require('../utils/numbers');
const { assertUnitAccess, unitScope } = require('./accessService');
const { nextDocumentNumber } = require('./numberingService');
const { requiredMaterials } = require('./bomService');
const inventory = require('../inventory/inventoryService');
const audit = require('./auditService');

const POPULATE = [
  { path: 'unit', select: 'code name' },
  { path: 'product', select: 'code name uom' },
  { path: 'bom', select: 'version outputQuantity' },
  { path: 'materials.product', select: 'code name uom' },
];

const reference = (order) => ({ kind: 'ProductionOrder', id: order._id, number: order.number });

async function loadOrder(id, user, session) {
  const order = await ProductionOrder.findById(id).session(session);
  if (!order) throw AppError.notFound('Production order');
  assertUnitAccess(user, order.unit);
  return order;
}

async function createProductionOrder(data, user) {
  assertUnitAccess(user, data.unit);

  return runInTransaction(async (session) => {
    const unit = await BusinessUnit.findById(data.unit).session(session);
    if (!unit || !unit.active) throw AppError.badRequest('Business unit not found or inactive');

    const bom = data.bom
      ? await BillOfMaterials.findById(data.bom).session(session)
      : await BillOfMaterials.findOne({ unit: unit._id, product: data.product, active: true }).session(session);

    if (!bom) throw AppError.badRequest('No active bill of materials found for this item', 'BOM_NOT_FOUND');
    if (!bom.unit.equals(unit._id)) throw AppError.badRequest('BOM belongs to a different business unit', 'UNIT_MISMATCH');
    if (!bom.active) throw AppError.badRequest(`BOM v${bom.version} is no longer active`, 'BOM_INACTIVE');

    const quantity = roundQty(data.quantity);
    const order = new ProductionOrder({
      number: await nextDocumentNumber('MO', unit.code, session),
      unit: unit._id,
      bom: bom._id,
      product: bom.product,
      quantity,
      materials: requiredMaterials(bom, quantity),
      // Picked now or, if left out, the unit's default when the order starts.
      warehouse: data.warehouse ? (await inventory.resolveWarehouse(unit._id, data.warehouse, session))._id : undefined,
      plannedDate: data.plannedDate,
      notes: data.notes,
      createdBy: user._id,
    });
    await order.save({ session });

    await audit.record({ user, action: 'production.create', entity: 'ProductionOrder', entityId: order._id, unit: unit._id, summary: `${order.number} planned for ${quantity} units`, session });
    return order;
  });
}

// Reserve every material up front. If any one is short, the transaction rolls
// back the reservations already made for the others.
async function startProductionOrder(id, user) {
  return runInTransaction(async (session) => {
    const order = await loadOrder(id, user, session);
    if (order.status !== 'planned') throw AppError.badRequest(`Order is ${order.status}, only planned orders can be started`, 'INVALID_STATUS');

    order.warehouse = order.warehouse || (await inventory.defaultWarehouse(order.unit, session))._id;
    for (const material of order.materials) {
      await inventory.reserveStock({ unitId: order.unit, warehouseId: order.warehouse, productId: material.product, quantity: material.requiredQuantity, session });
      material.reservedQuantity = material.requiredQuantity;
    }

    order.status = 'in_progress';
    order.startedAt = clock.now();
    await order.save({ session });

    await audit.record({ user, action: 'production.start', entity: 'ProductionOrder', entityId: order._id, unit: order.unit, summary: `${order.number} started, materials reserved`, session });
    return order;
  });
}

// Completes an order: consumes materials, books finished goods at the actual
// material cost. Works from "planned" too (reserve + consume in one step).
//
// options.producedQuantity  - defaults to the planned quantity
// options.consumption       - [{ product, quantity }] overrides for actual usage
async function completeProductionOrder(id, options, user) {
  return runInTransaction(async (session) => {
    const order = await loadOrder(id, user, session);
    if (!['planned', 'in_progress'].includes(order.status)) {
      throw AppError.badRequest(`Order is ${order.status} and cannot be completed`, 'INVALID_STATUS');
    }
    // Orders completed straight from "planned" never reserved anything.
    order.warehouse = order.warehouse || (await inventory.defaultWarehouse(order.unit, session))._id;

    const produced = roundQty(options.producedQuantity ?? order.quantity);
    if (produced <= 0) throw AppError.badRequest('Produced quantity must be greater than zero', 'INVALID_QUANTITY');
    if (produced > order.quantity + EPSILON) {
      throw AppError.badRequest(`Cannot produce more than the ${order.quantity} planned`, 'OVER_PRODUCTION');
    }

    const overrides = new Map((options.consumption || []).map((c) => [String(c.product), roundQty(c.quantity)]));
    for (const productId of overrides.keys()) {
      if (!order.materials.some((m) => String(m.product) === productId)) {
        throw AppError.badRequest('Consumption includes an item that is not in this order\'s BOM', 'NOT_IN_BOM');
      }
    }

    const ratio = produced / order.quantity;
    let materialCost = 0;

    for (const material of order.materials) {
      const standard = roundQty(material.requiredQuantity * ratio);
      const consume = overrides.get(String(material.product)) ?? standard;

      const { unitCost } = await inventory.consumeReserved({
        unitId: order.unit,
        warehouseId: order.warehouse,
        productId: material.product,
        reservedQuantity: material.reservedQuantity,
        quantity: consume,
        type: 'PRODUCTION_CONSUMPTION',
        reference: reference(order),
        user,
        session,
      });

      material.consumedQuantity = consume;
      material.reservedQuantity = 0;
      material.unitCost = roundMoney(unitCost);
      materialCost += consume * unitCost;
    }

    const unitCost = roundTo(materialCost / produced, 4);
    await inventory.receiveStock({
      unitId: order.unit,
      warehouseId: order.warehouse,
      productId: order.product,
      quantity: produced,
      unitCost,
      type: 'PRODUCTION_OUTPUT',
      reference: reference(order),
      user,
      session,
    });

    order.producedQuantity = produced;
    order.materialCost = roundMoney(materialCost);
    order.unitCost = unitCost;
    order.status = 'completed';
    order.completedAt = clock.now();
    await order.save({ session });

    await audit.record({
      user, action: 'production.complete', entity: 'ProductionOrder', entityId: order._id, unit: order.unit,
      summary: `${order.number} completed: ${produced} produced`, metadata: { materialCost: order.materialCost }, session,
    });
    return order;
  });
}

async function cancelProductionOrder(id, user) {
  return runInTransaction(async (session) => {
    const order = await loadOrder(id, user, session);
    if (!['planned', 'in_progress'].includes(order.status)) {
      throw AppError.badRequest(`Order is ${order.status} and cannot be cancelled`, 'INVALID_STATUS');
    }

    for (const material of order.materials) {
      if (material.reservedQuantity > 0) {
        await inventory.releaseReservation({ unitId: order.unit, warehouseId: order.warehouse, productId: material.product, quantity: material.reservedQuantity, session });
        material.reservedQuantity = 0;
      }
    }

    order.status = 'cancelled';
    order.cancelledAt = clock.now();
    await order.save({ session });
    await audit.record({ user, action: 'production.cancel', entity: 'ProductionOrder', entityId: order._id, unit: order.unit, summary: `${order.number} cancelled`, session });
    return order;
  });
}

async function listProductionOrders(query, user) {
  const filter = unitScope(user, query.unit);
  if (query.status) filter.status = query.status;
  if (query.product) filter.product = query.product;
  return paginate(ProductionOrder, filter, query, { sort: { createdAt: -1 }, populate: POPULATE });
}

async function getProductionOrder(id, user) {
  const order = await ProductionOrder.findById(id).populate(POPULATE).lean();
  if (!order) throw AppError.notFound('Production order');
  assertUnitAccess(user, order.unit._id);
  return order;
}

module.exports = {
  createProductionOrder,
  startProductionOrder,
  completeProductionOrder,
  cancelProductionOrder,
  listProductionOrders,
  getProductionOrder,
};
