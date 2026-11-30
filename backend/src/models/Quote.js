// A request for more (modules, units, limits) and the owner's priced offer
// (Stage 10).
//
//   requested --owner quotes--> quoted --customer accepts--> accepted
//      |                          |                            |
//   withdrawn / rejected     declined / cancelled        payment, or the
//                            (or past validUntil)        owner activates
//                                                              v
//                                                            active
//
// The owner can also write a quote with no request (sales-led). Every step is
// kept in `events`, and activation writes an entitlement change.
//
// `offer.periodPrice` is what the owner decided the customer pays for one
// billing period, before GST. The server never takes a price from the
// customer's browser.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const QUOTE_STATUSES = ['requested', 'quoted', 'accepted', 'active', 'rejected', 'declined', 'withdrawn', 'cancelled'];
const OPEN_QUOTE_STATUSES = ['requested', 'quoted', 'accepted'];

const limitsSchema = {
  units: { type: Number, min: -1 },
  users: { type: Number, min: -1 },
  warehouses: { type: Number, min: -1 },
  connectors: { type: Number, min: -1 },
  invoicesPerMonth: { type: Number, min: -1 },
  whatsappMessagesPerMonth: { type: Number, min: -1 },
};

const eventSchema = new Schema(
  {
    at: { type: Date, required: true },
    side: { type: String, enum: ['customer', 'owner', 'system'], required: true },
    by: { type: Schema.Types.ObjectId, ref: 'User' },
    byEmail: String,
    action: { type: String, required: true },
    note: { type: String, maxlength: 1000 },
  },
  { _id: false },
);

const quoteSchema = new Schema(
  {
    number: { type: String, required: true },
    status: { type: String, enum: QUOTE_STATUSES, required: true },
    request: {
      modules: [{ type: String }],
      extraUnits: { type: Number, min: 0 },
      limits: limitsSchema,
      cycle: { type: String, enum: ['monthly', 'yearly'] },
      message: { type: String, trim: true, maxlength: 1000 },
      requestedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      requestedByName: String,
      requestedAt: Date,
    },
    offer: {
      selection: {
        plan: String,
        modules: [{ type: String }],
        addOns: [{ type: String }],
        extraUnits: Number,
        cycle: { type: String, enum: ['monthly', 'yearly'] },
      },
      limits: limitsSchema,
      // List price breakdown for the period, for comparison on the quote.
      lines: [{ _id: false, label: String, amount: Number }],
      listPrice: Number, // rupees, one period, before GST
      periodPrice: Number, // rupees, one period, before GST - what is charged
      contractMonths: { type: Number, min: 1, max: 60 },
      validUntil: Date,
      note: { type: String, trim: true, maxlength: 1000 },
      priceVersion: Number,
      revision: { type: Number, default: 0 },
      quotedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      quotedByEmail: String,
      quotedAt: Date,
    },
    acceptedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    acceptedAt: Date,
    payment: { type: Schema.Types.ObjectId, ref: 'BillingPayment' },
    // payment (gateway), offline (bank payment the owner recorded), or
    // without_payment (owner activated it; billed outside StockFlow).
    activation: { type: String, enum: ['payment', 'offline', 'without_payment'] },
    activatedAt: Date,
    closedReason: { type: String, trim: true, maxlength: 500 },
    events: [eventSchema],
  },
  { timestamps: true, collection: 'quotes' },
);

quoteSchema.index({ number: 1 }, { unique: true });
quoteSchema.index({ status: 1, createdAt: -1 });
quoteSchema.plugin(tenantScope);

module.exports = model('Quote', quoteSchema);
module.exports.QUOTE_STATUSES = QUOTE_STATUSES;
module.exports.OPEN_QUOTE_STATUSES = OPEN_QUOTE_STATUSES;
