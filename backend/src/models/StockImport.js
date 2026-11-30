// One stock file brought into StockFlow (CSV, Excel, or later a Tally stock
// read). Keeps the whole journey: the file details, how its columns were
// mapped, a summary, and what was finally applied. The rows themselves live in
// stockImportRows (one document each) so big files stay fast to update. This is
// the import history screen, and the audit trail for "where did this
// quantity come from?".
//
// Status flow:
//   mapping -> previewed -> applying -> completed | completed_with_issues
//   (or cancelled / failed)

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const FIELDS = ['sku', 'quantity', 'warehouse', 'unitCost', 'name'];

const stockImportSchema = new Schema(
  {
    number: { type: String, required: true }, // IMP-00012
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit', required: true },
    defaultWarehouse: { type: Schema.Types.ObjectId, ref: 'Warehouse' },
    source: { type: String, enum: ['csv', 'xlsx', 'tally'], required: true },
    fileName: String,
    fileSize: Number,
    fileHash: String, // sha256, to spot the same file uploaded twice
    // set: the file is a stock count - make our balance match it.
    // add: the file lists quantities received - add them on top.
    mode: { type: String, enum: ['set', 'add'], default: 'set' },
    asOf: Date, // when the stock in the file was counted
    headers: [String],
    headerRow: { type: Number, default: 1 },
    mapping: { type: Map, of: Number }, // field -> column index
    summary: {
      total: { type: Number, default: 0 },
      ok: { type: Number, default: 0 },
      warning: { type: Number, default: 0 },
      error: { type: Number, default: 0 },
      review: { type: Number, default: 0 },
      applied: { type: Number, default: 0 },
      skipped: { type: Number, default: 0 },
      unchanged: { type: Number, default: 0 },
      quantityIn: { type: Number, default: 0 },
      quantityOut: { type: Number, default: 0 },
    },
    status: {
      type: String,
      enum: ['mapping', 'previewed', 'applying', 'completed', 'completed_with_issues', 'cancelled', 'failed'],
      default: 'mapping',
    },
    duplicateOf: { type: Schema.Types.ObjectId, ref: 'StockImport' },
    affectedSkus: [String],
    error: String,
    user: { type: Schema.Types.ObjectId, ref: 'User' },
    confirmedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    confirmedAt: Date,
    completedAt: Date,
    job: { type: Schema.Types.ObjectId, ref: 'Job' },
  },
  { timestamps: true, collection: 'stockImports' },
);

stockImportSchema.index({ tenant: 1, createdAt: -1 });
stockImportSchema.index({ tenant: 1, number: 1 }, { unique: true });
stockImportSchema.index({ tenant: 1, fileHash: 1 });
stockImportSchema.plugin(tenantScope);

module.exports = model('StockImport', stockImportSchema);
module.exports.FIELDS = FIELDS;
