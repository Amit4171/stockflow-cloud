// Current stock balance for one item in one warehouse (on hand, reserved,
// average cost). The ledger of how it got there is StockMovement. A unit's
// stock of an item is the sum of its warehouse rows.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');
const events = require('../events');

// One row per (warehouse, product). `unit` is copied from the warehouse so
// unit-level screens and access checks stay one indexed match. Never update
// these directly - go through
// inventory/inventoryService.js so every change produces a stock movement.
const inventorySchema = new Schema(
  {
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit', required: true },
    warehouse: { type: Schema.Types.ObjectId, ref: 'Warehouse', required: true },
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, default: 0, min: 0 },
    reserved: { type: Number, default: 0, min: 0 },
    // On hold: damaged, QC, disputed. Can't be sold, reserved or issued until released.
    blocked: { type: Number, default: 0, min: 0 },
    // Kept back from sales channels and sales-order reservations.
    safetyStock: { type: Number, default: 0, min: 0 },
    avgCost: { type: Number, default: 0, min: 0 },
    lastMovementAt: Date,
    // Stage 9: this row is our material held at a job worker. It is still
    // ours (counted in quantity and value) but not free to use here.
    atJobWorker: { type: Boolean },
  },
  { versionKey: false, collection: 'inventory' },
);

// Was unique on (unit, product) before warehouses; migration 0002 drops that.
inventorySchema.index({ warehouse: 1, product: 1 }, { unique: true });
// Unit-level lookups. Deliberately not the old { unit, product } key: older
// databases still carry that one as unique until migration 0002 drops it,
// and re-declaring the same keys with other options would stop startup.
inventorySchema.index({ unit: 1, product: 1, warehouse: 1 });
inventorySchema.index({ product: 1 });

inventorySchema.virtual('available').get(function available() {
  return Math.round((this.quantity - this.reserved - (this.blocked || 0)) * 1000) / 1000;
});
// What sales channels are told: free stock minus safety stock, never below 0.
inventorySchema.virtual('sellable').get(function sellable() {
  return Math.max(0, Math.round((this.quantity - this.reserved - (this.blocked || 0) - (this.safetyStock || 0)) * 1000) / 1000);
});

inventorySchema.set('toJSON', { virtuals: true });
inventorySchema.set('toObject', { virtuals: true });

inventorySchema.plugin(tenantScope);

// Every balance change goes through findOneAndUpdate in inventoryService, so
// this one hook tells the sales-channel sync that a unit's stock moved. It
// can fire inside a transaction that later rolls back; listeners only queue
// a delayed recount, which then finds nothing to send.
inventorySchema.post('findOneAndUpdate', (doc) => {
  if (doc?.tenant) events.publish('stock.changed', { tenant: String(doc.tenant), unit: String(doc.unit), product: String(doc.product) });
});

module.exports = model('Inventory', inventorySchema);
