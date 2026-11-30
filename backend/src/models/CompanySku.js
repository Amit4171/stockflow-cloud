// Company-level SKU (decision D2). Each business unit keeps its own item
// (own code, cost and stock); the company SKU is the one code the whole
// company and the outside world use for "the same thing" - for example the
// SKU on Amazon, Shopify or in Tally.
//
// Link: an item belongs to a SKU when its `catalogKey` equals the SKU code.
// That is the same key transfers already use to find the matching item in the
// other unit, so nothing existing changes meaning.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const companySkuSchema = new Schema(
  {
    code: { type: String, required: true, uppercase: true, trim: true, maxlength: 60, match: [/^[A-Z0-9][A-Z0-9._/-]*$/, 'Use letters, digits and . _ / -'] },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    uom: { type: String, trim: true, default: 'pcs', maxlength: 20 },
    category: { type: String, trim: true, maxlength: 80 },
    barcode: { type: String, trim: true, maxlength: 60 },
    description: { type: String, trim: true, maxlength: 1000 },
    active: { type: Boolean, default: true },
    // Stage 9: the brand catalogue this SKU belongs to (optional).
    brand: { type: Schema.Types.ObjectId, ref: 'Brand' },
  },
  { timestamps: true, collection: 'companySkus' },
);

companySkuSchema.index({ tenant: 1, code: 1 }, { unique: true });
companySkuSchema.index({ tenant: 1, barcode: 1 }, { unique: true, partialFilterExpression: { barcode: { $type: 'string' } } });

companySkuSchema.plugin(tenantScope);

module.exports = model('CompanySku', companySkuSchema);
