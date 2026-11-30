// One line of a stock file and what happened to it: matched item, the
// figures shown in the preview, and whether it was applied, skipped or needs
// a person to decide. Kept as separate documents (not inside StockImport) so
// a 20,000-line file can be applied row by row without rewriting one huge
// document each time.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const ROW_STATUSES = ['ok', 'warning', 'error', 'review', 'applied', 'skipped', 'unchanged'];

const rowSchema = new Schema(
  {
    import: { type: Schema.Types.ObjectId, ref: 'StockImport', required: true },
    line: { type: Number, required: true }, // line number in the file, header = 1
    raw: [String],
    sku: String,
    warehouseCode: String,
    quantity: Number,
    unitCost: Number,
    product: { type: Schema.Types.ObjectId, ref: 'Product' },
    productCode: String,
    productName: String,
    warehouse: { type: Schema.Types.ObjectId, ref: 'Warehouse' },
    // Preview figures. `ledgerAtAsOf` is what our books said at the moment the
    // file was counted; `current` is the balance now.
    current: Number,
    ledgerAtAsOf: Number,
    change: Number,
    laterMovements: Number, // net quantity moved after the file's date
    status: { type: String, enum: ROW_STATUSES, default: 'ok' },
    code: String, // machine-readable reason, e.g. UNKNOWN_SKU
    message: String,
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    // Set when a stock count (mode "set") was applied: the moment that count was
    // taken. An older file can then never overwrite a newer count.
    appliedAsOf: Date,
  },
  { timestamps: true, collection: 'stockImportRows' },
);

rowSchema.index({ import: 1, line: 1 }, { unique: true });
rowSchema.index({ import: 1, status: 1, line: 1 });
rowSchema.index({ tenant: 1, product: 1, warehouse: 1, appliedAsOf: -1 });
rowSchema.plugin(tenantScope);

module.exports = model('StockImportRow', rowSchema);
module.exports.ROW_STATUSES = ROW_STATUSES;
