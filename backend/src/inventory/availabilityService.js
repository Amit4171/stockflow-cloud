// What we can promise to sales channels, per company SKU.
//
//   free     = physical - reserved - blocked          (per warehouse row)
//   sellable = max(0, free - safety stock)            (per warehouse row)
//   channel  = max(0, sum of sellable - company channel buffer)
//
// Example from the brief: 100 on hand, open orders 10 + 8 + 5 + 7 are all
// reserved, so 70 is what every channel gets told.
//
// Only active warehouses of active items count, and never material sitting at
// a job worker (Stage 9). Connectors read this; they never keep their own
// balance.

const mongoose = require('mongoose');
const { Inventory, ChannelAllocation } = require('../models');
const { ALLOCATION_CHANNELS } = require('../models/ChannelAllocation');
const stockPolicy = require('./stockPolicy');

const round3 = (n) => Math.round(n * 1000) / 1000;

async function channelAvailability({ unit, sku, skus } = {}) {
  const policy = await stockPolicy.forTenant();
  const match = {};
  // `unit` may be one unit or a list (a manager's units, summed together).
  if (Array.isArray(unit)) match.unit = { $in: unit.map((u) => new mongoose.Types.ObjectId(String(u))) };
  else if (unit) match.unit = new mongoose.Types.ObjectId(String(unit));

  const productMatch = { 'p.active': { $ne: false }, 'p.catalogKey': { $type: 'string' } };
  if (sku) productMatch['p.catalogKey'] = String(sku).toUpperCase();
  if (skus) productMatch['p.catalogKey'] = { $in: skus.map((s) => String(s).toUpperCase()) };

  const rows = await Inventory.aggregate([
    { $match: match },
    { $lookup: { from: 'warehouses', localField: 'warehouse', foreignField: '_id', as: 'w' } },
    { $unwind: '$w' },
    { $match: { 'w.active': true, 'w.kind': { $ne: 'job_worker' } } },
    { $lookup: { from: 'products', localField: 'product', foreignField: '_id', as: 'p' } },
    { $unwind: '$p' },
    { $match: productMatch },
    {
      $project: {
        sku: '$p.catalogKey',
        type: '$p.type',
        name: '$p.name',
        quantity: 1,
        reserved: { $ifNull: ['$reserved', 0] },
        blocked: { $ifNull: ['$blocked', 0] },
        safetyStock: { $ifNull: ['$safetyStock', 0] },
      },
    },
    {
      $addFields: {
        sellable: { $max: [0, { $subtract: [{ $subtract: [{ $subtract: ['$quantity', '$reserved'] }, '$blocked'] }, '$safetyStock'] }] },
      },
    },
    {
      $group: {
        _id: '$sku',
        name: { $first: '$name' },
        types: { $addToSet: '$type' },
        physical: { $sum: '$quantity' },
        reserved: { $sum: '$reserved' },
        blocked: { $sum: '$blocked' },
        safetyStock: { $sum: '$safetyStock' },
        sellable: { $sum: '$sellable' },
      },
    },
    { $sort: { _id: 1 } },
  ]);

  return rows.map((r) => ({
    sku: r._id,
    name: r.name,
    // Raw materials have SKUs too (for transfers); channel mapping (Stage 6)
    // decides which SKUs are actually offered.
    types: r.types.sort(),
    physical: round3(r.physical),
    reserved: round3(r.reserved),
    blocked: round3(r.blocked),
    safetyStock: round3(r.safetyStock),
    sellable: round3(r.sellable),
    channelBuffer: policy.channelBuffer,
    available: round3(Math.max(0, r.sellable - policy.channelBuffer)),
  }));
}

// Applies a channel's share rule to the common pool. Rounded down: we never
// advertise a fraction of a unit we might not have.
function applyRule(available, rule) {
  if (!rule) return available;
  if (rule.mode === 'off') return 0;
  if (rule.mode === 'percent') return Math.floor((available * Math.min(100, rule.value)) / 100 + 1e-9);
  if (rule.mode === 'cap') return Math.min(available, rule.value);
  return available;
}

// What one channel would be told, per SKU: the pool after the company buffer,
// then that channel's share rule. This is the number a stock push sends.
async function channelStock({ channel, unit, sku, skus } = {}) {
  const rows = await channelAvailability({ unit, sku, skus });
  const rules = await ChannelAllocation.find({ channel, ...(rows.length < 500 && { sku: { $in: rows.map((r) => r.sku) } }) }).lean();
  const bySku = new Map(rules.map((r) => [r.sku, r]));
  return rows.map((r) => {
    const rule = bySku.get(r.sku);
    return { ...r, channel, rule: rule ? { mode: rule.mode, value: rule.value } : null, offered: round3(applyRule(r.available, rule)) };
  });
}

// Every SKU with the figure each channel would get - the "Distribution" view.
async function distribution({ unit, sku } = {}) {
  const rows = await channelAvailability({ unit, sku });
  const rules = await ChannelAllocation.find(rows.length < 500 ? { sku: { $in: rows.map((r) => r.sku) } } : {}).lean();
  const bySku = new Map();
  for (const r of rules) {
    if (!bySku.has(r.sku)) bySku.set(r.sku, {});
    bySku.get(r.sku)[r.channel] = r;
  }
  return rows.map((r) => ({
    ...r,
    channels: Object.fromEntries(ALLOCATION_CHANNELS.map((c) => {
      const rule = bySku.get(r.sku)?.[c];
      return [c, { rule: rule ? { mode: rule.mode, value: rule.value, note: rule.note } : null, offered: round3(applyRule(r.available, rule)) }];
    })),
  }));
}

module.exports = { channelAvailability, channelStock, distribution, applyRule };
