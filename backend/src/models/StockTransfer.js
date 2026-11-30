// Goods moving from one unit to another: pending -> in transit -> received
// (or cancelled). Each step's status change is kept in `history`.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');
const clock = require('../utils/clock');

const TRANSFER_STATUSES = ['pending', 'in_transit', 'received', 'cancelled'];

const transferLineSchema = new Schema(
  {
    // The same physical goods have a different item record on each side.
    fromProduct: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    toProduct: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, required: true, min: 0 },
    unitCost: { type: Number, default: 0 },
  },
  { _id: false },
);

const historySchema = new Schema(
  {
    status: { type: String, enum: TRANSFER_STATUSES, required: true },
    at: { type: Date, default: () => clock.now() },
    by: { type: Schema.Types.ObjectId, ref: 'User' },
    note: String,
  },
  { _id: false },
);

const stockTransferSchema = new Schema(
  {
    number: { type: String, required: true },
    fromUnit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit', required: true },
    toUnit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit', required: true },
    // Stage 9: the brands of the two units when the transfer was created.
    // crossGstin = the brands have different GSTINs, so in law this is a
    // sale between two registrations and needs a tax invoice.
    fromBrand: { type: Schema.Types.ObjectId, ref: 'Brand' },
    toBrand: { type: Schema.Types.ObjectId, ref: 'Brand' },
    crossGstin: { type: Boolean, default: false },
    status: { type: String, enum: TRANSFER_STATUSES, default: 'pending' },
    // Where the goods left from (set at dispatch) and arrived in (set at receipt).
    fromWarehouse: { type: Schema.Types.ObjectId, ref: 'Warehouse' },
    toWarehouse: { type: Schema.Types.ObjectId, ref: 'Warehouse' },
    lines: { type: [transferLineSchema], validate: (v) => v.length > 0 },
    history: [historySchema],
    requestedAt: { type: Date, default: () => clock.now() },
    dispatchedAt: Date,
    receivedAt: Date,
    notes: { type: String, trim: true, maxlength: 500 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, collection: 'stockTransfers' },
);

stockTransferSchema.index({ fromUnit: 1, status: 1, requestedAt: -1 });
stockTransferSchema.index({ toUnit: 1, status: 1, requestedAt: -1 });

// Document numbers restart per company: PO-U2-00001 can exist for each of them.
stockTransferSchema.index({ tenant: 1, number: 1 }, { unique: true });
stockTransferSchema.plugin(tenantScope);

module.exports = model('StockTransfer', stockTransferSchema);
module.exports.TRANSFER_STATUSES = TRANSFER_STATUSES;
