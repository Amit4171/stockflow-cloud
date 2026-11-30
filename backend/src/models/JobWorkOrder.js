// A job work order (Stage 9): materials sent to an outside job worker (a
// supplier marked as a job worker) who processes them and sends back
// finished or semi-finished goods.
//
// The material stays the company's stock the whole time. While it is out it
// sits in the job worker's own warehouse (kind 'job_worker', one per unit and
// job worker), so stock valuation, the ledger and the stock check keep
// working. The order keeps a running account per material:
//
//   at the job worker = issued - returned - consumed - scrapped
//
// and every movement is written down as a dated document: a delivery challan
// for each issue, a receipt for each lot of goods that comes back, and a
// return for unused material.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');
const clock = require('../utils/clock');

// open                nothing sent yet (the only state that can be cancelled)
// at_worker           material is out, no goods back yet
// partially_received  some goods back
// received            every planned piece is back, but material is still at
//                     the job worker - return it or write it off to finish
// completed           settled: nothing left at the job worker
const JOB_WORK_STATUSES = ['open', 'at_worker', 'partially_received', 'received', 'completed', 'cancelled'];

const docLineSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, required: true, min: 0 },
    // Average cost when the line moved, so challans and costing never change
    // when later purchases move the average.
    unitCost: { type: Number, default: 0 },
  },
  { _id: false },
);

const materialSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    // For the full planned output. Standard use per finished piece is
    // plannedQuantity / order quantity.
    plannedQuantity: { type: Number, required: true, min: 0 },
    issuedQuantity: { type: Number, default: 0, min: 0 },
    returnedQuantity: { type: Number, default: 0, min: 0 },
    consumedQuantity: { type: Number, default: 0, min: 0 },
    scrapQuantity: { type: Number, default: 0, min: 0 },
  },
  { _id: false },
);

// A delivery challan: material leaving for the job worker. GST law asks for
// one with every such movement (CGST Rule 45).
const issueSchema = new Schema(
  {
    number: { type: String, required: true },
    at: { type: Date, default: () => clock.now() },
    by: { type: Schema.Types.ObjectId, ref: 'User' },
    lines: [docLineSchema],
    vehicleNumber: { type: String, trim: true, maxlength: 20 },
    note: { type: String, trim: true, maxlength: 500 },
  },
  { _id: false },
);

const receiptSchema = new Schema(
  {
    number: { type: String, required: true },
    at: { type: Date, default: () => clock.now() },
    by: { type: Schema.Types.ObjectId, ref: 'User' },
    // Good pieces taken into stock, and pieces the job worker spoiled.
    quantity: { type: Number, required: true, min: 0 },
    rejectedQuantity: { type: Number, default: 0, min: 0 },
    consumed: [docLineSchema],
    scrap: [docLineSchema],
    materialCost: { type: Number, default: 0 },
    scrapCost: { type: Number, default: 0 },
    charges: { type: Number, default: 0 },
    // (material + scrap + charges) / good pieces.
    unitCost: { type: Number, default: 0 },
    workerChallan: { type: String, trim: true, maxlength: 40 },
    note: { type: String, trim: true, maxlength: 500 },
  },
  { _id: false },
);

const returnSchema = new Schema(
  {
    number: { type: String, required: true },
    at: { type: Date, default: () => clock.now() },
    by: { type: Schema.Types.ObjectId, ref: 'User' },
    lines: [docLineSchema],
    // true when the material didn't come back and was written off at close.
    writtenOff: { type: Boolean, default: false },
    note: { type: String, trim: true, maxlength: 500 },
  },
  { _id: false },
);

const jobWorkOrderSchema = new Schema(
  {
    number: { type: String, required: true },
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit', required: true },
    jobWorker: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true },
    // Our warehouse: materials leave from it and finished goods come back to it.
    warehouse: { type: Schema.Types.ObjectId, ref: 'Warehouse', required: true },
    // The job worker's place, as a warehouse of this unit.
    workerWarehouse: { type: Schema.Types.ObjectId, ref: 'Warehouse', required: true },
    process: { type: String, required: true, trim: true, maxlength: 120 },
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, required: true, min: 0 },
    receivedQuantity: { type: Number, default: 0, min: 0 },
    rejectedQuantity: { type: Number, default: 0, min: 0 },
    // Job worker's charge per good piece, before GST.
    ratePerUnit: { type: Number, default: 0, min: 0 },
    materials: { type: [materialSchema], validate: (v) => v.length > 0 },
    issues: [issueSchema],
    receipts: [receiptSchema],
    returns: [returnSchema],
    status: { type: String, enum: JOB_WORK_STATUSES, default: 'open' },
    expectedDate: Date,
    firstIssuedAt: Date,
    completedAt: Date,
    cancelledAt: Date,
    // Closed before every planned piece came back.
    shortClosed: { type: Boolean, default: false },
    totalMaterialCost: { type: Number, default: 0 },
    totalCharges: { type: Number, default: 0 },
    notes: { type: String, trim: true, maxlength: 500 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, collection: 'jobWorkOrders' },
);

jobWorkOrderSchema.index({ tenant: 1, number: 1 }, { unique: true });
jobWorkOrderSchema.index({ unit: 1, status: 1, createdAt: -1 });
jobWorkOrderSchema.index({ jobWorker: 1, status: 1 });
// Challans are looked up by number from the printed copy.
jobWorkOrderSchema.index({ tenant: 1, 'issues.number': 1 });
jobWorkOrderSchema.plugin(tenantScope);

module.exports = model('JobWorkOrder', jobWorkOrderSchema);
module.exports.JOB_WORK_STATUSES = JOB_WORK_STATUSES;
