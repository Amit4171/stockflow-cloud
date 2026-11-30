// A manufacturing run: planned -> in progress (materials reserved) ->
// completed (materials consumed, finished goods added) or cancelled.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');
const clock = require('../utils/clock');

const PRODUCTION_STATUSES = ['planned', 'in_progress', 'completed', 'cancelled'];

const materialSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    requiredQuantity: { type: Number, required: true, min: 0 },
    reservedQuantity: { type: Number, default: 0, min: 0 },
    consumedQuantity: { type: Number, default: 0, min: 0 },
    unitCost: { type: Number, default: 0 },
  },
  { _id: false },
);

const productionOrderSchema = new Schema(
  {
    number: { type: String, required: true },
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit', required: true },
    bom: { type: Schema.Types.ObjectId, ref: 'BillOfMaterials', required: true },
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, required: true, min: 0 },
    producedQuantity: { type: Number, default: 0, min: 0 },
    status: { type: String, enum: PRODUCTION_STATUSES, default: 'planned' },
    // Warehouse materials are reserved in and output goes to. Fixed when the
    // order starts, so changing the unit's default later can't strand a reservation.
    warehouse: { type: Schema.Types.ObjectId, ref: 'Warehouse' },
    materials: [materialSchema],
    plannedDate: { type: Date, default: () => clock.now() },
    startedAt: Date,
    completedAt: Date,
    cancelledAt: Date,
    materialCost: { type: Number, default: 0 },
    unitCost: { type: Number, default: 0 },
    notes: { type: String, trim: true, maxlength: 500 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, collection: 'productionOrders' },
);

productionOrderSchema.index({ unit: 1, status: 1, plannedDate: -1 });
productionOrderSchema.index({ unit: 1, completedAt: -1 });

// Document numbers restart per company: PO-U2-00001 can exist for each of them.
productionOrderSchema.index({ tenant: 1, number: 1 }, { unique: true });
productionOrderSchema.plugin(tenantScope);

module.exports = model('ProductionOrder', productionOrderSchema);
module.exports.PRODUCTION_STATUSES = PRODUCTION_STATUSES;
