// Goods receipt note (GRN): what actually arrived from a supplier, with or
// without a purchase order. Creating one adds stock.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');
const clock = require('../utils/clock');

const receiptLineSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, required: true, min: 0 },
    unitCost: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const materialReceiptSchema = new Schema(
  {
    number: { type: String, required: true },
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit', required: true },
    purchaseOrder: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder' },
    // Where the goods went. Older receipts don't have it (they went to MAIN).
    warehouse: { type: Schema.Types.ObjectId, ref: 'Warehouse' },
    supplier: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true },
    lines: { type: [receiptLineSchema], validate: (v) => v.length > 0 },
    totalValue: { type: Number, default: 0 },
    receivedAt: { type: Date, default: () => clock.now() },
    receivedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    notes: { type: String, trim: true, maxlength: 500 },
  },
  { timestamps: true, collection: 'materialReceipts' },
);

materialReceiptSchema.index({ unit: 1, receivedAt: -1 });
materialReceiptSchema.index({ purchaseOrder: 1 });

// Document numbers restart per company: PO-U2-00001 can exist for each of them.
materialReceiptSchema.index({ tenant: 1, number: 1 }, { unique: true });
materialReceiptSchema.plugin(tenantScope);

module.exports = model('MaterialReceipt', materialReceiptSchema);
