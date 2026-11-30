// An order that came from outside StockFlow: Shopify, Amazon, Flipkart, our
// public API, or typed in by hand for a channel we don't connect to yet.
//
// This is also the external-order map: (channel, externalOrderId) is unique
// per company, so a webhook delivered twice can never reserve stock twice.
// Connectors never keep stock themselves - they only create and update these
// orders, and the central inventory does the rest.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');
const clock = require('../utils/clock');

const CHANNELS = ['shopify', 'amazon', 'flipkart', 'api', 'manual'];

// reserved   - stock is held for it
// short      - arrived but there wasn't enough sellable stock; nothing held,
//              needs a person (the marketplace has already sold it)
// dispatched - shipped, stock left the warehouse
// cancelled  - cancelled before dispatch, holds released
// returned   - every dispatched unit came back
// partially_returned - some came back
const CHANNEL_ORDER_STATUSES = ['reserved', 'short', 'dispatched', 'cancelled', 'returned', 'partially_returned'];

const lineSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    // The SKU text the channel sent us, kept for support questions.
    sku: { type: String, trim: true, maxlength: 80 },
    quantity: { type: Number, required: true, min: 0.001 },
    reservedQuantity: { type: Number, default: 0, min: 0 },
    dispatchedQuantity: { type: Number, default: 0, min: 0 },
    returnedQuantity: { type: Number, default: 0, min: 0 },
    // Cost at dispatch, so a return goes back in at the same value.
    unitCost: { type: Number, default: 0 },
    unitPrice: { type: Number, default: 0, min: 0 },
  },
  { _id: true },
);

// What happened to the order, in order. `eventId` is the channel's own id for
// the notification (when it sends one) - a repeat with the same id is ignored.
const eventSchema = new Schema(
  {
    type: { type: String, required: true },
    eventId: { type: String, trim: true, maxlength: 120 },
    note: { type: String, trim: true, maxlength: 300 },
    user: { type: Schema.Types.ObjectId, ref: 'User' },
    at: { type: Date, default: () => clock.now() },
  },
  { _id: false },
);

const channelOrderSchema = new Schema(
  {
    channel: { type: String, enum: CHANNELS, required: true },
    externalOrderId: { type: String, required: true, trim: true, maxlength: 120 },
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit', required: true },
    warehouse: { type: Schema.Types.ObjectId, ref: 'Warehouse', required: true },
    status: { type: String, enum: CHANNEL_ORDER_STATUSES, required: true },
    shortReason: { type: String, maxlength: 300 },
    lines: { type: [lineSchema], validate: [(v) => v.length > 0, 'An order needs at least one line'] },
    customerName: { type: String, trim: true, maxlength: 160 },
    placedAt: Date,
    events: [eventSchema],
  },
  { timestamps: true, collection: 'channelOrders' },
);

channelOrderSchema.index({ tenant: 1, channel: 1, externalOrderId: 1 }, { unique: true });
channelOrderSchema.index({ tenant: 1, status: 1, createdAt: -1 });
channelOrderSchema.index({ unit: 1, createdAt: -1 });

channelOrderSchema.plugin(tenantScope);

module.exports = model('ChannelOrder', channelOrderSchema);
module.exports.CHANNELS = CHANNELS;
module.exports.CHANNEL_ORDER_STATUSES = CHANNEL_ORDER_STATUSES;
