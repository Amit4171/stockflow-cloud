// The stock ledger: one append-only row per stock change, with the balance
// after it. Reports and audits rely on this never being edited or deleted.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');
const clock = require('../utils/clock');

const MOVEMENT_TYPES = [
  'OPENING',
  'ADJUSTMENT_IN',
  'ADJUSTMENT_OUT',
  'PURCHASE_RECEIPT',
  'PRODUCTION_CONSUMPTION',
  'PRODUCTION_OUTPUT',
  'TRANSFER_OUT',
  'TRANSFER_IN',
  'TRANSFER_RETURN',
  'SALES_DISPATCH',
  // Moving stock between two warehouses of the same unit (instant, same cost).
  'WAREHOUSE_OUT',
  'WAREHOUSE_IN',
  // Stage 3: holds (quantity 0, see blockedChange), sales-channel orders, and
  // ledger corrections from reconciliation.
  'STOCK_BLOCK',
  'STOCK_UNBLOCK',
  'CHANNEL_DISPATCH',
  'CHANNEL_RETURN',
  'RECONCILIATION',
  // Stage 4: quantities from a stock file (CSV / Excel / Tally stock read).
  'STOCK_IMPORT',
  // Stage 9: job work. ISSUE and RETURN move material between our warehouse
  // and the job worker's (two lines, opposite signs); CONSUMPTION and SCRAP
  // use it up at the job worker; OUTPUT brings the finished goods in.
  'JOB_WORK_ISSUE',
  'JOB_WORK_RETURN',
  'JOB_WORK_CONSUMPTION',
  'JOB_WORK_SCRAP',
  'JOB_WORK_OUTPUT',
];

// Append-only ledger. quantity is signed: positive = stock in, negative = out.
const stockMovementSchema = new Schema(
  {
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit', required: true },
    // Required for new rows; rows from before warehouses get the unit's
    // default warehouse from migration 0002.
    warehouse: { type: Schema.Types.ObjectId, ref: 'Warehouse' },
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    // Only on STOCK_BLOCK / STOCK_UNBLOCK: how much was put on or taken off hold.
    blockedChange: Number,
    type: { type: String, enum: MOVEMENT_TYPES, required: true },
    quantity: { type: Number, required: true },
    balanceAfter: { type: Number, required: true },
    unitCost: { type: Number, default: 0 },
    value: { type: Number, default: 0 },
    reference: {
      kind: String,
      id: Schema.Types.ObjectId,
      number: String,
    },
    note: { type: String, trim: true, maxlength: 300 },
    user: { type: Schema.Types.ObjectId, ref: 'User' },
    occurredAt: { type: Date, default: () => clock.now() },
  },
  { versionKey: false, collection: 'stockMovements' },
);

stockMovementSchema.index({ unit: 1, occurredAt: -1 });
stockMovementSchema.index({ product: 1, occurredAt: -1 });
stockMovementSchema.index({ unit: 1, type: 1, occurredAt: -1 });
stockMovementSchema.index({ 'reference.id': 1 });
stockMovementSchema.index({ warehouse: 1, occurredAt: -1 });

stockMovementSchema.plugin(tenantScope);

module.exports = model('StockMovement', stockMovementSchema);
module.exports.MOVEMENT_TYPES = MOVEMENT_TYPES;
