// Item mapping, shared by every connector: which StockFlow item is which item
// in the outside system (a Tally stock item, a Shopify variant, an Amazon or
// Flipkart listing).
//
//   ExternalItem      - what the outside system has, refreshed on each sync
//   ExternalItemLink  - our item <-> their item, per connection and unit
//
// Matching is deliberately cautious. Automatic matches need an exact,
// unambiguous key on both sides and the same unit of measure; everything
// else is left for a person, because a wrong match moves the wrong stock.

const mongoose = require('mongoose');
const { ExternalItem, ExternalItemLink, Product } = require('../../models');
const { assertUnitAccess } = require('../../services/accessService');
const audit = require('../../services/auditService');
const AppError = require('../../utils/AppError');
const clock = require('../../utils/clock');
const { escapeRegex } = require('../../utils/text');
const { sameUnit } = require('../../../../shared/utilities/tallyXml');
const registry = require('./registry');

const key = (v) => String(v || '').trim().toUpperCase();

// How a provider's items are matched to ours (see registry.js):
//   field - which of their values is compared ('externalId' for Tally, where
//           the item name is the key; 'sku' for the sales channels)
//   by    - which of our values are tried, in order
function matchRule(conn) {
  return registry.get(conn.provider).itemMatch || { field: 'sku', by: ['sku', 'code'] };
}

function assertConnUnit(conn, unitId, label) {
  if (!conn.units.map(String).includes(String(unitId))) {
    throw AppError.badRequest(`That item is not in a unit linked to this ${label} connection`, 'UNIT_MISMATCH');
  }
}

// Saves the outside system's current item list. Items missing from a full
// list are marked inactive (kept, so old links still explain themselves).
async function saveExternalItems(conn, items, { complete = true } = {}) {
  const now = clock.now();
  const ops = items.map((i) => {
    const set = { lastSeenAt: now, active: true };
    for (const f of ['name', 'sku', 'group', 'baseUnit', 'meta']) if (i[f] !== undefined) set[f] = i[f];
    if (i.quantity !== undefined) Object.assign(set, { quantity: i.quantity, quantityAt: now });
    return { updateOne: { filter: { connection: conn._id, externalId: i.externalId }, update: { $set: set }, upsert: true } };
  });
  for (let i = 0; i < ops.length; i += 1000) await ExternalItem.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
  let removed = 0;
  if (complete) {
    const gone = await ExternalItem.updateMany(
      { connection: conn._id, active: true, externalId: { $nin: items.map((i) => i.externalId) } },
      { $set: { active: false } },
    );
    removed = gone.modifiedCount;
  }
  return { saved: items.length, removed };
}

// Links unmapped items whose key exactly equals one outside item's key.
// Two outside items with the same key, or two of our items with the same
// name, are ambiguous and skipped.
async function autoMatch(conn, user) {
  const rule = matchRule(conn);
  const externals = await ExternalItem.find({ connection: conn._id, active: true }).select('externalId sku baseUnit').lean();
  const unitOf = new Map(externals.map((e) => [e.externalId, e.baseUnit]));
  const byKey = new Map();
  for (const e of externals) {
    const k = key(e[rule.field]);
    if (!k) continue;
    byKey.set(k, byKey.has(k) ? null : e.externalId); // null = ambiguous
  }
  let made = 0;
  for (const unit of conn.units) {
    const linked = await ExternalItemLink.find({ connection: conn._id, unit }).select('product externalId').lean();
    const takenExternal = new Set(linked.map((l) => l.externalId));
    const products = await Product.find({ unit, _id: { $nin: linked.map((l) => l.product) } }).select('code catalogKey name uom').lean();
    const nameCount = new Map();
    products.forEach((p) => nameCount.set(key(p.name), (nameCount.get(key(p.name)) || 0) + 1));
    const valueOf = { code: (p) => p.code, sku: (p) => p.catalogKey, name: (p) => (nameCount.get(key(p.name)) === 1 ? p.name : null) };
    for (const p of products) {
      for (const how of rule.by) {
        const value = valueOf[how](p);
        const ext = value ? byKey.get(key(value)) : null;
        if (!ext || takenExternal.has(ext)) continue;
        if (!sameUnit(p.uom, unitOf.get(ext))) break; // a person has to confirm a unit difference
        try {
          await ExternalItemLink.create({ connection: conn._id, unit, product: p._id, externalId: ext, matchedBy: how, updatedBy: user?._id });
          takenExternal.add(ext);
          made += 1;
        } catch (err) {
          if (err.code !== 11000) throw err;
        }
        break;
      }
    }
  }
  return made;
}

// Our items in the connection's units, each with its outside item (if any).
async function itemMap(conn, { unit, search, status, page = 1, limit = 50 } = {}, user) {
  const label = registry.get(conn.provider).label;
  const units = unit ? [String(unit)] : conn.units.map(String);
  if (unit && !conn.units.map(String).includes(String(unit))) throw AppError.badRequest(`That unit is not linked to this ${label} connection`, 'UNIT_MISMATCH');
  units.forEach((u) => assertUnitAccess(user, u));
  const unitIds = units.map((u) => new mongoose.Types.ObjectId(u));
  const filter = { unit: { $in: unitIds } };
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ code: rx }, { name: rx }, { catalogKey: rx }];
  }
  const links = await ExternalItemLink.find({ connection: conn._id, unit: { $in: unitIds } }).lean();
  const linkBy = new Map(links.map((l) => [String(l.product), l]));
  if (status === 'mapped') filter._id = { $in: links.map((l) => l.product) };
  if (status === 'unmapped') filter._id = { $nin: links.map((l) => l.product) };
  const [products, total, all, externalCount] = await Promise.all([
    Product.find(filter).sort({ code: 1 }).skip((page - 1) * limit).limit(limit).select('code name catalogKey uom unit active').lean(),
    Product.countDocuments(filter),
    Product.countDocuments({ unit: { $in: unitIds } }),
    ExternalItem.countDocuments({ connection: conn._id, active: true }),
  ]);
  const wanted = products.map((p) => linkBy.get(String(p._id))?.externalId).filter(Boolean);
  const externals = await ExternalItem.find({ connection: conn._id, externalId: { $in: wanted } }).lean();
  const extBy = new Map(externals.map((e) => [e.externalId, e]));
  return {
    data: products.map((p) => {
      const link = linkBy.get(String(p._id));
      const ext = link ? extBy.get(link.externalId) : null;
      return {
        product: p,
        link: link ? {
          externalId: link.externalId,
          externalName: ext?.name,
          externalSku: ext?.sku,
          matchedBy: link.matchedBy,
          missing: !ext || !ext.active,
          externalUnit: ext?.baseUnit,
          unitDiffers: !sameUnit(p.uom, ext?.baseUnit),
          lastPushedQty: link.lastPushedQty,
          lastPushedAt: link.lastPushedAt,
          pushError: link.pushError,
        } : null,
      };
    }),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
    counts: { mapped: links.length, unmapped: all - links.length, externalItems: externalCount },
  };
}

// The outside system's items, for the "pick an item" search.
async function externalItems(conn, { search, limit = 50 } = {}) {
  const filter = { connection: conn._id, active: true };
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: rx }, { sku: rx }, { externalId: rx }];
  }
  return ExternalItem.find(filter).sort({ name: 1 }).limit(limit).select('externalId name sku group baseUnit quantity quantityAt').lean();
}

// Sets (or with an empty externalId, removes) one item's link. Returns the
// new link, or null when removed.
async function setLink(conn, { product, externalId, allowUnitDifference }, user) {
  const { label } = registry.get(conn.provider);
  const prod = await Product.findById(product).select('code unit uom').lean();
  if (!prod) throw AppError.notFound('Item');
  assertConnUnit(conn, prod.unit, label);
  assertUnitAccess(user, prod.unit);
  const auditBase = { user, entity: 'Product', entityId: prod._id, unit: prod.unit };
  if (!externalId) {
    await ExternalItemLink.deleteOne({ connection: conn._id, product: prod._id });
    await audit.record({ ...auditBase, action: `${conn.provider}.mapping.remove`, summary: `${prod.code} unmapped from ${label} ("${conn.name}")` });
    return { product: prod._id, link: null };
  }
  const ext = await ExternalItem.findOne({ connection: conn._id, externalId, active: true }).lean();
  if (!ext) throw AppError.badRequest(`${label} has no item "${externalId}". Sync items first if it was added recently.`, 'UNKNOWN_EXTERNAL_ITEM');
  const taken = await ExternalItemLink.findOne({ connection: conn._id, unit: prod.unit, externalId, product: { $ne: prod._id } }).populate('product', 'code').lean();
  if (taken) throw AppError.conflict(`"${ext.name || externalId}" is already mapped to ${taken.product?.code}. Unmap that item first.`, 'EXTERNAL_ITEM_TAKEN');
  // Quantities go across one-for-one, so 7 pcs would land as 7 Kg.
  const unitDiffers = !sameUnit(prod.uom, ext.baseUnit);
  if (unitDiffers && !allowUnitDifference) {
    throw AppError.conflict(`${prod.code} is counted in ${prod.uom} but "${ext.name || externalId}" is kept in ${ext.baseUnit} in ${label}. Quantities go across one-for-one, so confirm only if both mean the same thing.`, 'UNIT_DIFFERS');
  }
  // A new link starts without a "last pushed" figure, so the next stock push
  // sends it in full.
  await ExternalItemLink.findOneAndUpdate(
    { connection: conn._id, product: prod._id },
    { $set: { externalId, unit: prod.unit, matchedBy: 'manual', updatedBy: user?._id }, $unset: { lastPushedQty: 1, lastPushedAt: 1, pushError: 1, pushErrorAt: 1 } },
    { upsert: true },
  );
  await audit.record({
    ...auditBase,
    action: `${conn.provider}.mapping.set`,
    summary: `${prod.code} mapped to ${label} item "${ext.name || externalId}"${unitDiffers ? ` (units differ: ${prod.uom} / ${ext.baseUnit}, confirmed)` : ''}`,
  });
  return { product: prod._id, link: { externalId, matchedBy: 'manual', externalUnit: ext.baseUnit, unitDiffers } };
}

// The company SKUs of the connection's items, for connectors whose API can
// only look listings up by SKU (Flipkart has no "list all my listings").
async function candidateSkus(conn, limit = 2000) {
  const keys = await Product.distinct('catalogKey', { unit: { $in: conn.units }, active: true, catalogKey: { $exists: true, $nin: [null, ''] } });
  return keys.sort().slice(0, limit);
}

module.exports = { saveExternalItems, autoMatch, itemMap, externalItems, setLink, candidateSkus };
