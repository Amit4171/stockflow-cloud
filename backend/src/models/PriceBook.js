// The owner's price list (Stage 10). One document per version.
//
// A version starts as a draft the owner edits freely. Publishing fixes it for
// good: from then on it is never changed, because subscriptions point at the
// version they were bought under (`tenant.subscription.priceVersion`) and keep
// its modules and limits until they renew. To change prices again the owner
// makes a new draft (a copy of the current version) and publishes that.
//
// The version in force is the published one with the latest `effectiveFrom`
// that has already arrived, so a price rise can be announced a month ahead.
//
// Platform-level data: no tenant field, readable only by the owner's screens
// (customers see the current prices through GET /billing/catalog).

const { Schema, model } = require('mongoose');

const moduleSchema = new Schema(
  {
    id: { type: String, required: true },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    price: { type: Number, required: true, min: 0 },
    summary: { type: String, trim: true, maxlength: 300 },
    core: { type: Boolean, default: false },
    includedMessagesPerMonth: { type: Number, min: 0 },
  },
  { _id: false },
);

const planSchema = new Schema(
  {
    id: { type: String, required: true },
    name: { type: String, required: true, trim: true, maxlength: 40 },
    price: { type: Number, required: true, min: 0 },
    modules: [{ type: String }],
    units: { type: Number, required: true, min: 1 },
    // null = unlimited
    users: { type: Number, min: 1, default: null },
    invoicesPerMonth: { type: Number, min: 1, default: null },
    warehouses: { type: Number, min: 1, required: true },
    connectors: { type: Number, min: 0, required: true },
    whatsappMessagesPerMonth: { type: Number, min: 0 },
    blurb: { type: String, trim: true, maxlength: 200 },
    popular: { type: Boolean, default: false },
    extras: [{ type: String, trim: true, maxlength: 120 }],
    // false = not offered to new buyers; existing subscribers keep it.
    available: { type: Boolean, default: true },
  },
  { _id: false },
);

const priceBookSchema = new Schema(
  {
    version: { type: Number, required: true, min: 1 },
    status: { type: String, enum: ['draft', 'published'], default: 'draft' },
    effectiveFrom: Date,
    modules: [moduleSchema],
    plans: [planSchema],
    custom: {
      name: { type: String, trim: true, maxlength: 40, default: 'Enterprise' },
      warehousesPerUnit: { type: Number, min: 1, default: 3 },
      connectors: { type: Number, min: 0, default: 5 },
      available: { type: Boolean, default: true },
    },
    extraUnitPrice: { type: Number, required: true, min: 0 },
    yearlyMonthsCharged: { type: Number, required: true, min: 1, max: 12 },
    notes: { type: String, trim: true, maxlength: 500 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdByEmail: String,
    publishedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    publishedByEmail: String,
    publishedAt: Date,
  },
  { timestamps: true, collection: 'priceBooks' },
);

priceBookSchema.index({ version: 1 }, { unique: true });
priceBookSchema.index({ status: 1, effectiveFrom: 1 });

module.exports = model('PriceBook', priceBookSchema);
