// What the company ordered from a supplier, and how much has arrived so far.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');
const clock = require('../utils/clock');

const PO_STATUSES = ['open', 'partially_received', 'received', 'closed', 'cancelled'];

const lineSchema = new Schema({
  product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
  quantity: { type: Number, required: true, min: 0 },
  unitPrice: { type: Number, required: true, min: 0 },
  receivedQuantity: { type: Number, default: 0, min: 0 },
});

const purchaseOrderSchema = new Schema(
  {
    number: { type: String, required: true },
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit', required: true },
    supplier: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true },
    status: { type: String, enum: PO_STATUSES, default: 'open' },
    orderDate: { type: Date, default: () => clock.now() },
    expectedDate: Date,
    lines: { type: [lineSchema], validate: (v) => v.length > 0 },
    subtotal: { type: Number, default: 0 },
    notes: { type: String, trim: true, maxlength: 500 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, collection: 'purchaseOrders' },
);

purchaseOrderSchema.index({ unit: 1, status: 1, orderDate: -1 });
purchaseOrderSchema.index({ supplier: 1, orderDate: -1 });

// Document numbers restart per company: PO-U2-00001 can exist for each of them.
purchaseOrderSchema.index({ tenant: 1, number: 1 }, { unique: true });
purchaseOrderSchema.plugin(tenantScope);

module.exports = model('PurchaseOrder', purchaseOrderSchema);
module.exports.PO_STATUSES = PO_STATUSES;
