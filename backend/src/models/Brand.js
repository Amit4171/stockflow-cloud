// A brand inside the company (Stage 9). The company (tenant) is the parent
// organisation; a brand groups business units and company SKUs so they can
// be reported on and given to people together.
//
// Brands are optional. A unit without a brand belongs to the company
// directly, which is how every company worked before Stage 9.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const brandSchema = new Schema(
  {
    code: { type: String, required: true, uppercase: true, trim: true, match: [/^[A-Z0-9-]{2,12}$/, 'Brand code must be 2-12 letters, digits or dashes'] },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    // The legal entity that trades under the brand, when it isn't the company
    // itself (a group company). Shown on challans; GSTIN decides whether a
    // transfer between brands is a taxable supply.
    legalName: { type: String, trim: true, maxlength: 160 },
    gstin: { type: String, uppercase: true, trim: true, match: [GSTIN, 'GSTIN looks wrong'] },
    description: { type: String, trim: true, maxlength: 500 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true, collection: 'brands' },
);

brandSchema.index({ tenant: 1, code: 1 }, { unique: true });
brandSchema.plugin(tenantScope);

module.exports = model('Brand', brandSchema);
