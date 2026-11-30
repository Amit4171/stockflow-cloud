// One WhatsApp message StockFlow sent (or decided not to send) for a
// company: who it was for, which template with which values, why it was
// sent, and what Meta said happened to it.
//
// Rows are created first (status `queued`) and sent by the job queue, so a
// slow or failing WhatsApp never holds up a dispatch, and retries are safe:
// the job checks the row before sending again. `dedupeKey` makes sure an
// automation sends one message per event (one dispatch notice per order,
// one reminder per invoice per reminder day).
//
// Phone numbers are personal data: rows are deleted after a year.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const MESSAGE_STATUSES = ['queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'skipped'];
const PURPOSES = ['order_dispatched', 'payment_reminder', 'low_stock', 'manual', 'test'];

const whatsAppMessageSchema = new Schema(
  {
    connection: { type: Schema.Types.ObjectId, ref: 'IntegrationConnection', required: true },
    purpose: { type: String, enum: PURPOSES, required: true },
    to: { type: String, required: true, maxlength: 15 },
    contact: {
      kind: { type: String, enum: ['customer', 'supplier', 'staff', 'manual'] },
      id: Schema.Types.ObjectId,
      name: { type: String, maxlength: 160 },
    },
    template: {
      name: { type: String, maxlength: 512 },
      language: { type: String, maxlength: 15 },
    },
    variables: [{ type: String, maxlength: 1024 }],
    // The document the message is about (sales order, invoice).
    related: {
      kind: { type: String, maxlength: 40 },
      id: Schema.Types.ObjectId,
      number: { type: String, maxlength: 60 },
    },
    status: { type: String, enum: MESSAGE_STATUSES, default: 'queued' },
    skipReason: { type: String, maxlength: 300 },
    waMessageId: { type: String, maxlength: 200 },
    error: {
      code: { type: String, maxlength: 40 },
      message: { type: String, maxlength: 500 },
    },
    attempts: { type: Number, default: 0 },
    sentAt: Date,
    deliveredAt: Date,
    readAt: Date,
    failedAt: Date,
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    dedupeKey: { type: String, maxlength: 200 },
  },
  { timestamps: true, collection: 'whatsappMessages' },
);

whatsAppMessageSchema.index({ tenant: 1, dedupeKey: 1 }, { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } });
whatsAppMessageSchema.index({ waMessageId: 1 }, { partialFilterExpression: { waMessageId: { $type: 'string' } } });
whatsAppMessageSchema.index({ connection: 1, createdAt: -1 });
whatsAppMessageSchema.index({ tenant: 1, createdAt: -1 });
whatsAppMessageSchema.index({ createdAt: 1 }, { expireAfterSeconds: 365 * 24 * 3600 });
whatsAppMessageSchema.plugin(tenantScope);

module.exports = model('WhatsAppMessage', whatsAppMessageSchema);
module.exports.MESSAGE_STATUSES = MESSAGE_STATUSES;
module.exports.PURPOSES = PURPOSES;
