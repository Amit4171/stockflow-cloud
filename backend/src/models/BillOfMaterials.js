// Recipe for a finished good or component: which materials, how many.
// Versioned - a new BOM deactivates the old one but keeps it for history.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const componentSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const billOfMaterialsSchema = new Schema(
  {
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit', required: true },
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    version: { type: Number, required: true, min: 1 },
    // How many finished units one run of this recipe yields.
    outputQuantity: { type: Number, default: 1, min: 0 },
    components: { type: [componentSchema], validate: (v) => v.length > 0 },
    active: { type: Boolean, default: true },
    notes: { type: String, trim: true, maxlength: 500 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, collection: 'billsOfMaterials' },
);

billOfMaterialsSchema.index({ unit: 1, product: 1, version: 1 }, { unique: true });
billOfMaterialsSchema.index({ unit: 1, active: 1 });

billOfMaterialsSchema.plugin(tenantScope);

module.exports = model('BillOfMaterials', billOfMaterialsSchema);
