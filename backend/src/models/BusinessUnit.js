// A business unit (location) inside a company - a factory, shop or store.
// Stock is always held per unit and is never mixed between units.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const businessUnitSchema = new Schema(
  {
    // Short code used as the prefix for every item and document number, e.g. "U1".
    code: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
      match: [/^[A-Z0-9]{1,6}$/, 'Unit code must be 1-6 letters or digits'],
    },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    type: { type: String, enum: ['trading', 'manufacturing', 'mixed'], default: 'trading' },
    description: { type: String, trim: true, maxlength: 500 },
    address: { type: String, trim: true, maxlength: 300 },
    active: { type: Boolean, default: true },
    // Stage 9: the brand this unit trades under (optional).
    brand: { type: Schema.Types.ObjectId, ref: 'Brand' },
  },
  { timestamps: true },
);

// Codes are unique within a company; two companies can both have a "U1" or "SUP-0001".
businessUnitSchema.index({ tenant: 1, code: 1 }, { unique: true });
businessUnitSchema.index({ tenant: 1, brand: 1 });
businessUnitSchema.plugin(tenantScope);

module.exports = model('BusinessUnit', businessUnitSchema, 'businessUnits');
