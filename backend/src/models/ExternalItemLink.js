// SKU mapping: which of our items is which item in the outside system. One
// link per item and connection, and within one business unit an outside item
// can only be linked to one of ours - otherwise one Tally item would get two
// items' movements. (A Tally company covering two units has U1-F001 and
// U2-F001 both pointing at the same Tally item, which is correct.)

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const externalItemLinkSchema = new Schema(
  {
    connection: { type: Schema.Types.ObjectId, ref: 'IntegrationConnection', required: true },
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit', required: true },
    externalId: { type: String, required: true, maxlength: 200 },
    matchedBy: { type: String, enum: ['code', 'sku', 'name', 'manual'], default: 'manual' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    // Sales channels only: the last quantity we told the channel, so a stock
    // push sends only what changed. Cleared to force a full resend.
    lastPushedQty: Number,
    lastPushedAt: Date,
    pushError: { type: String, maxlength: 300 },
    pushErrorAt: Date,
  },
  { timestamps: true, collection: 'externalItemLinks' },
);

externalItemLinkSchema.index({ connection: 1, product: 1 }, { unique: true });
externalItemLinkSchema.index({ connection: 1, unit: 1, externalId: 1 }, { unique: true });

externalItemLinkSchema.plugin(tenantScope);

module.exports = model('ExternalItemLink', externalItemLinkSchema);
