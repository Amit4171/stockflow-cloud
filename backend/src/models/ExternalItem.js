// An item as the outside system knows it: a Tally stock item, later a
// Shopify variant or an Amazon listing. Refreshed on each master sync; used
// to suggest and check SKU mappings. `quantity` is the outside system's own
// figure from its last stock read - for comparison only, never our balance.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const externalItemSchema = new Schema(
  {
    connection: { type: Schema.Types.ObjectId, ref: 'IntegrationConnection', required: true },
    externalId: { type: String, required: true, maxlength: 200 }, // Tally: the item name (Tally's key)
    name: { type: String, maxlength: 200 },
    sku: { type: String, maxlength: 120 },
    group: { type: String, maxlength: 120 },
    baseUnit: { type: String, maxlength: 30 },
    quantity: Number,
    rate: Number,
    quantityAt: Date,
    lastSeenAt: Date,
    active: { type: Boolean, default: true }, // false = gone from the outside system
    // Provider ids needed to write back (e.g. Shopify inventory item id,
    // Flipkart listing id). Never shown as-is to users.
    meta: Schema.Types.Mixed,
  },
  { timestamps: true, collection: 'externalItems' },
);

externalItemSchema.index({ connection: 1, externalId: 1 }, { unique: true });

externalItemSchema.plugin(tenantScope);

module.exports = model('ExternalItem', externalItemSchema);
