// Sales invoice raised from a dispatched sales order. One invoice per order,
// enforced by a unique index so double-clicks can't bill twice.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');
const clock = require('../utils/clock');

const invoiceLineSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    description: String,
    quantity: { type: Number, required: true },
    unitPrice: { type: Number, required: true },
    amount: { type: Number, required: true },
  },
  { _id: false },
);

const invoiceSchema = new Schema(
  {
    number: { type: String, required: true },
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit', required: true },
    // Unique: a sales order can only ever be invoiced once, even under races.
    salesOrder: { type: Schema.Types.ObjectId, ref: 'SalesOrder', required: true, unique: true },
    customer: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
    issueDate: { type: Date, default: () => clock.now() },
    dueDate: Date,
    lines: [invoiceLineSchema],
    subtotal: { type: Number, required: true },
    taxRate: { type: Number, required: true },
    taxAmount: { type: Number, required: true },
    total: { type: Number, required: true },
    status: { type: String, enum: ['unpaid', 'paid', 'void'], default: 'unpaid' },
    paidAt: Date,
  },
  { timestamps: true },
);

invoiceSchema.index({ unit: 1, status: 1, issueDate: -1 });

// Document numbers restart per company: PO-U2-00001 can exist for each of them.
invoiceSchema.index({ tenant: 1, number: 1 }, { unique: true });
invoiceSchema.plugin(tenantScope);

module.exports = model('Invoice', invoiceSchema);
