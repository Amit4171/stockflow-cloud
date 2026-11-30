// The pretend shop behind a connection in Simulated mode (one per
// connection). It holds what the real Shopify / Amazon / Flipkart account
// would hold - listings with the stock figure we last sent, and orders - so
// every part of the sync (item list, stock push, order import, webhooks) can
// be tried end to end without an account. See integrations/core/simulator.js.
//
// Nothing here is StockFlow data: deleting it only resets the simulation.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const listingSchema = new Schema(
  {
    externalId: { type: String, required: true },
    name: String,
    sku: String,
    baseUnit: String,
    quantity: { type: Number, default: 0 }, // what StockFlow last told the shop
    quantityAt: Date,
    archived: { type: Boolean, default: false }, // the shop refuses stock updates for it
  },
  { _id: false },
);

const orderLineSchema = new Schema(
  { externalId: String, sku: String, quantity: Number, unitPrice: Number },
  { _id: false },
);

const orderSchema = new Schema(
  {
    externalOrderId: { type: String, required: true },
    status: { type: String, enum: ['open', 'shipped', 'cancelled', 'returned'], default: 'open' },
    lines: [orderLineSchema],
    customerName: String,
    placedAt: Date,
    updatedAt: Date,
  },
  { _id: false },
);

const simulatedChannelSchema = new Schema(
  {
    connection: { type: Schema.Types.ObjectId, ref: 'IntegrationConnection', required: true },
    listings: [listingSchema],
    orders: [orderSchema],
    nextOrderNo: { type: Number, default: 1001 },
  },
  { timestamps: true, collection: 'simulatedChannels' },
);

simulatedChannelSchema.index({ connection: 1 }, { unique: true });

simulatedChannelSchema.plugin(tenantScope);

module.exports = model('SimulatedChannel', simulatedChannelSchema);
