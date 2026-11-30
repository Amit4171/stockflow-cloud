// A place where stock physically sits, inside one business unit (decision
// D1): main store, a second godown, a shop floor store, a 3PL. Stock balances
// are kept per (warehouse, item); the unit's stock is the sum of its
// warehouses.
//
// Every unit has exactly one default warehouse. Anything that doesn't name a
// warehouse (older documents, simple screens) uses it, which is how all
// stock that existed before warehouses ended up in "MAIN".

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const warehouseSchema = new Schema(
  {
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit', required: true },
    code: { type: String, required: true, uppercase: true, trim: true, match: [/^[A-Z0-9-]{1,12}$/, 'Use 1-12 letters, digits or dashes'] },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    kind: { type: String, enum: ['store', 'godown', 'shop', 'production', 'third_party', 'other', 'job_worker'], default: 'store' },
    // Stage 9: for kind 'job_worker' - our material held at this job worker.
    // Created and managed by job work orders only; nothing else can move
    // stock in or out of it (see inventoryService.resolveWarehouse).
    jobWorker: { type: Schema.Types.ObjectId, ref: 'Supplier' },
    address: { type: String, trim: true, maxlength: 300 },
    isDefault: { type: Boolean, default: false },
    // Inactive warehouses keep their history but can't receive new stock.
    // They can only be switched off when empty - we never delete stock data.
    active: { type: Boolean, default: true },
  },
  { timestamps: true, collection: 'warehouses' },
);

warehouseSchema.index({ tenant: 1, unit: 1, code: 1 }, { unique: true });
// One default per unit, enforced by the database.
warehouseSchema.index({ tenant: 1, unit: 1, jobWorker: 1 }, { unique: true, partialFilterExpression: { jobWorker: { $type: 'objectId' } } });
warehouseSchema.index({ tenant: 1, unit: 1, isDefault: 1 }, { unique: true, partialFilterExpression: { isDefault: true } });

warehouseSchema.plugin(tenantScope);

module.exports = model('Warehouse', warehouseSchema);
