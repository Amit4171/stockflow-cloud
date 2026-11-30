// One stock check: every inventory row compared with its ledger and with the
// open documents that should be holding stock. Kept so the owner can see when
// the books last agreed and what was corrected.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const issueSchema = new Schema(
  {
    kind: { type: String, enum: ['ledger_mismatch', 'blocked_mismatch', 'reserved_mismatch'], required: true },
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit' },
    warehouse: { type: Schema.Types.ObjectId, ref: 'Warehouse' },
    product: { type: Schema.Types.ObjectId, ref: 'Product' },
    productCode: String,
    warehouseCode: String,
    expected: Number,
    actual: Number,
    difference: Number,
    fixed: { type: Boolean, default: false },
  },
  { _id: true },
);

const reconciliationRunSchema = new Schema(
  {
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit' },
    rowsChecked: { type: Number, default: 0 },
    issues: [issueSchema],
    fixedAt: Date,
    fixedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    user: { type: Schema.Types.ObjectId, ref: 'User' },
    trigger: { type: String, enum: ['manual', 'scheduled'], default: 'manual' },
  },
  { timestamps: true, collection: 'reconciliationRuns' },
);

reconciliationRunSchema.index({ tenant: 1, createdAt: -1 });
reconciliationRunSchema.plugin(tenantScope);

module.exports = model('ReconciliationRun', reconciliationRunSchema);
