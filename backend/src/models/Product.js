// An item a unit stocks: raw material, component or finished good.
// Items belong to one unit; `catalogKey` links the same item across units.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const PRODUCT_TYPES = ['raw_material', 'component', 'finished_good'];

// A product record always belongs to exactly one business unit. The same real
// world item sold by two units is two records (U1-F001 and U2-F001) linked by a
// shared catalogKey. This keeps stock, cost and codes fully separated.
const productSchema = new Schema(
  {
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit', required: true },
    code: { type: String, required: true, uppercase: true, trim: true },
    codePrefix: { type: String, required: true, uppercase: true, match: /^[A-Z]{1,3}$/ },
    catalogKey: { type: String, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, trim: true, maxlength: 1000 },
    type: { type: String, enum: PRODUCT_TYPES, required: true },
    category: { type: String, trim: true, maxlength: 80 },
    uom: { type: String, trim: true, default: 'pcs', maxlength: 20 },
    costPrice: { type: Number, min: 0, default: 0 },
    sellingPrice: { type: Number, min: 0, default: 0 },
    reorderLevel: { type: Number, min: 0, default: 0 },
    reorderQuantity: { type: Number, min: 0, default: 0 },
    preferredSupplier: { type: Schema.Types.ObjectId, ref: 'Supplier' },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);

productSchema.index({ unit: 1, code: 1 }, { unique: true });
productSchema.index(
  { unit: 1, catalogKey: 1 },
  { unique: true, partialFilterExpression: { catalogKey: { $type: 'string' } } },
);
productSchema.index({ unit: 1, type: 1, active: 1 });
productSchema.index({ catalogKey: 1 });

productSchema.plugin(tenantScope);

module.exports = model('Product', productSchema);
module.exports.PRODUCT_TYPES = PRODUCT_TYPES;
