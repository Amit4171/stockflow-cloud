// How much of a SKU's sellable stock each sales channel is shown.
//
// No rule = the channel sees everything that is sellable (after the company
// buffer). A rule can switch a SKU off for a channel, show only a percentage
// of it, or cap it at a number of units - e.g. "show Amazon at most 20 so the
// shop counter never runs dry".
//
// These are ceilings on what we *advertise*, not stock set aside: every order
// still reserves from the one central balance, so two channels can never sell
// the same unit even if their shares add up to more than 100%.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');
const { CHANNELS } = require('./ChannelOrder');

const ALLOCATION_CHANNELS = CHANNELS.filter((c) => c !== 'manual');

const channelAllocationSchema = new Schema(
  {
    sku: { type: String, required: true, uppercase: true, trim: true, maxlength: 80 },
    channel: { type: String, enum: ALLOCATION_CHANNELS, required: true },
    mode: { type: String, enum: ['off', 'percent', 'cap'], required: true },
    value: { type: Number, min: 0, default: 0 },
    note: { type: String, maxlength: 200 },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, collection: 'channelAllocations' },
);

channelAllocationSchema.index({ tenant: 1, sku: 1, channel: 1 }, { unique: true });
channelAllocationSchema.plugin(tenantScope);

module.exports = model('ChannelAllocation', channelAllocationSchema);
module.exports.ALLOCATION_CHANNELS = ALLOCATION_CHANNELS;
