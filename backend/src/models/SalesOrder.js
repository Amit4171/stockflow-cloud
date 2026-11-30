// What a customer ordered: confirmed -> dispatched (stock leaves) -> invoiced,
// or cancelled before dispatch.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');
const clock = require('../utils/clock');

const SALES_STATUSES = ['confirmed', 'dispatched', 'invoiced', 'cancelled'];

const salesLineSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, required: true, min: 0 },
    unitPrice: { type: Number, required: true, min: 0 },
    // Filled in at dispatch from the inventory's moving average cost (COGS).
    unitCost: { type: Number, default: 0 },
    // How much of this line is held for the order (when the company reserves
    // at confirmation - see Tenant settings.stockPolicy.salesReservation).
    reservedQuantity: { type: Number, default: 0, min: 0 },
  },
  { _id: false },
);

const salesOrderSchema = new Schema(
  {
    number: { type: String, required: true },
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit', required: true },
    customer: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
    status: { type: String, enum: SALES_STATUSES, default: 'confirmed' },
    // Warehouse the goods are reserved in / dispatched from. Fixed at creation.
    warehouse: { type: Schema.Types.ObjectId, ref: 'Warehouse' },
    // Set when the company switched to reserving at confirmation but this
    // older order couldn't be covered. It can still be dispatched once stock
    // is free; the flag just tells people to look.
    stockShort: { type: Boolean, default: false },
    orderDate: { type: Date, default: () => clock.now() },
    lines: { type: [salesLineSchema], validate: (v) => v.length > 0 },
    subtotal: { type: Number, default: 0 },
    taxRate: { type: Number, default: 18, min: 0, max: 100 },
    dispatchedAt: Date,
    invoice: { type: Schema.Types.ObjectId, ref: 'Invoice' },
    notes: { type: String, trim: true, maxlength: 500 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, collection: 'salesOrders' },
);

salesOrderSchema.index({ unit: 1, status: 1, orderDate: -1 });
salesOrderSchema.index({ customer: 1, orderDate: -1 });

// Document numbers restart per company: PO-U2-00001 can exist for each of them.
salesOrderSchema.index({ tenant: 1, number: 1 }, { unique: true });
salesOrderSchema.plugin(tenantScope);

module.exports = model('SalesOrder', salesOrderSchema);
module.exports.SALES_STATUSES = SALES_STATUSES;
