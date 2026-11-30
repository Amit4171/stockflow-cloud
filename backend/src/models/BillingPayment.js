// One payment from a customer to StockFlow (our revenue), with the GST
// breakdown printed on their tax invoice. Tenant-scoped like everything else;
// the platform owner reads across companies through runAsSystem().

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

// One attempt to pay us, and - once paid - the GST invoice for it. Amounts are
// integers in paise so no rupee ever gets lost to floating point.
const lineSchema = new Schema(
  { label: String, amount: Number },
  { _id: false },
);

const billingPaymentSchema = new Schema(
  {
    provider: { type: String, enum: ['razorpay', 'mock', 'offline'], required: true },
    orderId: { type: String, required: true, unique: true },
    paymentId: String,
    status: { type: String, enum: ['created', 'paid', 'failed'], default: 'created' },
    method: String, // upi / card / bank_transfer / cheque ...
    reference: String, // UTR or cheque number for offline payments

    selection: {
      plan: String,
      modules: [String],
      addOns: [String], // Stage 10
      extraUnits: Number,
      cycle: String,
    },
    // Stage 10: the price book version the amount was worked out from, and
    // the accepted quote this pays for (if any).
    priceVersion: Number,
    quote: { type: Schema.Types.ObjectId, ref: 'Quote' },
    lines: [lineSchema],
    subtotal: { type: Number, required: true },
    credit: { type: Number, default: 0 },
    taxable: { type: Number, required: true },
    gst: {
      kind: { type: String, enum: ['CGST+SGST', 'IGST'] },
      cgst: Number,
      sgst: Number,
      igst: Number,
    },
    amount: { type: Number, required: true }, // what the customer pays, GST included

    billedTo: { name: String, state: String, gstin: String },
    invoiceNumber: { type: String, sparse: true, unique: true },
    periodStart: Date,
    periodEnd: Date,
    paidAt: Date,
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, collection: 'billingPayments' },
);

billingPaymentSchema.index({ status: 1, paidAt: -1 });
billingPaymentSchema.plugin(tenantScope);

module.exports = model('BillingPayment', billingPaymentSchema);
