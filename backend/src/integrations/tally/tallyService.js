// TallyPrime connections: setting one up, pairing the Tally Bridge, and what
// the bridge reports back (heartbeat, item and godown lists, stock figures).
// Posting stock movements to Tally lives in postingService.js.
//
// How the pieces fit:
//
//   StockFlow screen                    customer's PC
//   ----------------                    -------------
//   create connection  -> pairing code
//                                       bridge: pair <code>  -> gets a token
//                                       bridge: heartbeat every 30 s
//                                       bridge: items + godowns from Tally
//   map items/godowns
//                                       bridge: pulls vouchers, posts them to
//                                       Tally on localhost:9000, reports back
//
// The bridge only ever connects out to us. Tally's port stays closed to the
// internet, and a stolen bridge token can do nothing but sync stock for that
// one company - it can be revoked from the screen at any time.

const mongoose = require('mongoose');
const crypto = require('crypto');
const { IntegrationConnection, ExternalItem, ExternalItemLink, Inventory, Warehouse } = require('../../models');
const { randomToken, sha256 } = require('../../security/crypto');
const { runAsSystem } = require('../../security/tenantContext');
const { assertUnitAccess } = require('../../services/accessService');
const audit = require('../../services/auditService');
const imports = require('../../inventory/importService');
const connections = require('../core/connections');
const items = require('../core/items');
const AppError = require('../../utils/AppError');
const clock = require('../../utils/clock');
const { assertWithinLimit } = require('../../billing/entitlementService');
const xml = require('../../../../shared/utilities/tallyXml');

const { TALLY_DEFAULT_GODOWN } = xml;

const PAIRING_MINUTES = 15;
const HEARTBEAT_SECONDS = 30;
// No 0/O, 1/I/L: the code is read off a screen and typed on another PC.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const COMMANDS = ['sync_masters', 'read_stock', 'test_tally'];

const FAMILIES = ['purchase', 'sale', 'sales_return', 'adjustment', 'production', 'godown_transfer', 'unit_transfer'];
const DEFAULT_VOUCHER_TYPES = {
  purchase: 'Receipt Note',
  sale: 'Delivery Note',
  sales_return: 'Rejections In',
  adjustment: 'Stock Journal',
  production: 'Stock Journal',
  godown_transfer: 'Stock Journal',
  unit_transfer: 'Stock Journal',
};

const normaliseCode = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function newPairingCode() {
  const bytes = crypto.randomBytes(8);
  const raw = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function voucherTypes(conn) {
  return { ...DEFAULT_VOUCHER_TYPES, ...(conn.settings?.voucherTypes || {}) };
}

function godownFor(conn, warehouseId) {
  const map = conn.settings?.godowns || {};
  return map[String(warehouseId)] || conn.settings?.defaultGodown || TALLY_DEFAULT_GODOWN;
}

// ------------------------------------------------------------ screen side

async function assertUnitsFree(units, exceptId) {
  const clash = await IntegrationConnection.findOne({ provider: 'tally', units: { $in: units }, _id: { $ne: exceptId } }).select('name').lean();
  if (clash) throw AppError.conflict(`One of these units is already linked to the Tally connection "${clash.name}". A unit can post to only one Tally company.`, 'UNIT_ALREADY_LINKED');
}

const checkUnits = connections.checkUnits;

async function list() {
  const conns = await IntegrationConnection.find({ provider: 'tally' }).sort({ createdAt: 1 });
  return conns.map(connections.present);
}

async function get(id) {
  return connections.present(await connections.load(id, 'tally'));
}

// A new connection comes with its first pairing code. The code is shown once;
// we keep only its hash.
async function create({ name, units }, user) {
  const unitIds = await checkUnits(units, user);
  // The plan limit first: "your plan allows one connection" is the more
  // useful answer than a unit clash on a connection they can't add anyway.
  await assertWithinLimit('connectors');
  await assertUnitsFree(unitIds);
  const code = newPairingCode();
  const conn = await IntegrationConnection.create({
    provider: 'tally',
    name,
    units: unitIds,
    status: 'awaiting_bridge',
    settings: { voucherTypes: DEFAULT_VOUCHER_TYPES, godowns: {}, defaultGodown: TALLY_DEFAULT_GODOWN, postingEnabled: true },
    bridge: { pairingCodeHash: sha256(normaliseCode(code)), pairingExpiresAt: new Date(clock.now().getTime() + PAIRING_MINUTES * 60000), commands: [] },
    // Real time, not the business clock: movements are picked up by when
    // they were recorded (see postingService), and history from before the
    // connection is already in Tally.
    postFrom: new Date(),
    postFromId: new mongoose.Types.ObjectId(),
    createdBy: user?._id,
  });
  await audit.record({ user, action: 'tally.connection.create', entity: 'IntegrationConnection', entityId: conn._id, summary: `Tally connection "${name}" created` });
  await connections.log(conn, { action: 'created', message: 'Connection created; waiting for the Tally Bridge to pair', user });
  return { connection: connections.present(conn), pairingCode: code, pairingExpiresAt: conn.bridge.pairingExpiresAt };
}

// A fresh code, e.g. for a new PC. The bridge that pairs with it replaces the
// current one (the old token stops working at that moment, not before, so
// syncing doesn't stop while someone walks to the other PC).
async function newPairing(id, user) {
  const conn = await connections.load(id, 'tally');
  const code = newPairingCode();
  conn.bridge.pairingCodeHash = sha256(normaliseCode(code));
  conn.bridge.pairingExpiresAt = new Date(clock.now().getTime() + PAIRING_MINUTES * 60000);
  await conn.save();
  await audit.record({ user, action: 'tally.pairing.create', entity: 'IntegrationConnection', entityId: conn._id, summary: `New Tally Bridge pairing code for "${conn.name}"` });
  return { pairingCode: code, pairingExpiresAt: conn.bridge.pairingExpiresAt };
}

async function revokeBridge(id, user) {
  const conn = await connections.load(id, 'tally');
  conn.bridge.tokenHash = undefined;
  conn.bridge.pairingCodeHash = undefined;
  conn.bridge.pairingExpiresAt = undefined;
  conn.status = 'awaiting_bridge';
  await conn.save();
  await audit.record({ user, action: 'tally.bridge.revoke', entity: 'IntegrationConnection', entityId: conn._id, summary: `Tally Bridge access revoked for "${conn.name}"` });
  await connections.log(conn, { action: 'revoked', status: 'warning', message: 'Bridge access revoked from StockFlow', user });
  return connections.present(conn);
}

async function updateSettings(id, body, user) {
  const conn = await connections.load(id, 'tally');
  const changes = [];
  if (body.name !== undefined) { conn.name = body.name; changes.push('name'); }
  if (body.units) {
    const unitIds = await checkUnits(body.units, user);
    await assertUnitsFree(unitIds, conn._id);
    conn.units = unitIds;
    changes.push('units');
  }
  if (body.company !== undefined) {
    const known = conn.bridge?.tallyCompanies || [];
    if (body.company && known.length && !known.includes(body.company)) {
      throw AppError.badRequest(`Tally doesn't have a company called "${body.company}" open. Open it in Tally, or pick one of: ${known.join(', ')}`, 'UNKNOWN_TALLY_COMPANY');
    }
    conn.set('external.account', body.company || undefined);
    changes.push('company');
  }
  const settings = { ...(conn.settings || {}) };
  if (body.voucherTypes) {
    settings.voucherTypes = { ...voucherTypes(conn), ...body.voucherTypes };
    changes.push('voucher types');
  }
  if (body.godowns) {
    const warehouses = await Warehouse.find({ _id: { $in: Object.keys(body.godowns) }, unit: { $in: conn.units } }).select('_id').lean();
    if (warehouses.length !== Object.keys(body.godowns).length) throw AppError.badRequest('Godowns can only be set for warehouses of the linked units', 'WAREHOUSE_MISMATCH');
    const next = { ...(settings.godowns || {}) };
    for (const [w, g] of Object.entries(body.godowns)) {
      if (g) next[w] = g;
      else delete next[w];
    }
    settings.godowns = next;
    changes.push('godowns');
  }
  if (body.defaultGodown !== undefined) { settings.defaultGodown = body.defaultGodown || TALLY_DEFAULT_GODOWN; changes.push('default godown'); }
  if (body.postingEnabled !== undefined) { settings.postingEnabled = body.postingEnabled; changes.push(body.postingEnabled ? 'posting resumed' : 'posting paused'); }
  conn.settings = settings;
  conn.markModified('settings');
  if (body.postFrom) {
    // Moving the start earlier makes older movements eligible; the scan
    // starts again from there. Already-posted movements stay posted.
    const from = new Date(body.postFrom);
    if (from > new Date()) throw AppError.badRequest('"Post movements from" cannot be in the future', 'INVALID_DATE');
    if (!conn.postFrom || from < conn.postFrom) conn.outboxCheckedAt = undefined;
    conn.postFrom = from;
    conn.postFromId = undefined;
    changes.push('post-from date');
  }
  if (body.enabled !== undefined) {
    if (body.enabled && !conn.enabled) await assertWithinLimit('connectors');
    conn.enabled = body.enabled;
    changes.push(body.enabled ? 'enabled' : 'disabled');
  }
  await conn.save();
  await audit.record({ user, action: 'tally.connection.update', entity: 'IntegrationConnection', entityId: conn._id, summary: `Tally connection "${conn.name}" updated: ${changes.join(', ') || 'no changes'}` });
  if (body.godowns || body.voucherTypes) await require('./postingService').recheckBlocked(conn);
  return connections.present(conn);
}

// Ask the bridge to do something on its next heartbeat.
async function queueCommand(id, command, user) {
  if (!COMMANDS.includes(command)) throw AppError.badRequest('Unknown command', 'UNKNOWN_COMMAND');
  const conn = await connections.load(id, 'tally');
  if (!conn.bridge?.tokenHash) throw AppError.badRequest('Pair the Tally Bridge first', 'BRIDGE_NOT_PAIRED');
  await IntegrationConnection.updateOne({ _id: conn._id }, { $addToSet: { 'bridge.commands': command } });
  await connections.log(conn, { action: 'command', message: `Asked the bridge to ${command.replace('_', ' ')}`, user });
  return { queued: command, deliveredWithin: `${HEARTBEAT_SECONDS} seconds, if the bridge is running` };
}

async function remove(id, user) {
  const conn = await connections.load(id, 'tally');
  const { TallyPosting } = require('../../models');
  const sending = await TallyPosting.countDocuments({ connection: conn._id, status: 'sending' });
  if (sending) throw AppError.conflict('Vouchers are being posted right now. Pause posting, wait a minute, then try again.', 'POSTING_IN_PROGRESS');
  await Promise.all([
    ExternalItem.deleteMany({ connection: conn._id }),
    ExternalItemLink.deleteMany({ connection: conn._id }),
    TallyPosting.deleteMany({ connection: conn._id, status: { $ne: 'posted' } }),
  ]);
  // Posted vouchers and the sync log are kept as history; the connection is
  // switched off rather than deleted so they still have something to point at.
  conn.enabled = false;
  conn.status = 'disabled';
  conn.bridge.tokenHash = undefined;
  conn.bridge.pairingCodeHash = undefined;
  conn.units = [];
  await conn.save();
  await audit.record({ user, action: 'tally.connection.remove', entity: 'IntegrationConnection', entityId: conn._id, summary: `Tally connection "${conn.name}" disconnected` });
  return { removed: true };
}

// ------------------------------------------------------------ item mapping

// Mapping is shared with the other connectors (core/items.js). Tally keeps
// its own field names in responses (tallyUnit, missingInTally) for the
// screen and the API documented in Stage 5.
const tallyLink = (link) => link && { ...link, tallyUnit: link.externalUnit, missingInTally: link.missing };

async function itemMap(id, query, user) {
  const conn = await connections.load(id, 'tally');
  const res = await items.itemMap(conn, query, user);
  return { ...res, data: res.data.map((r) => ({ ...r, link: tallyLink(r.link) })), counts: { ...res.counts, tallyItems: res.counts.externalItems } };
}

async function tallyItems(id, query) {
  return items.externalItems(await connections.load(id, 'tally'), query);
}

async function setLink(id, body, user) {
  const conn = await connections.load(id, 'tally');
  const res = await items.setLink(conn, body, user);
  await require('./postingService').recheckBlocked(conn);
  return { ...res, link: tallyLink(res.link) };
}

const autoMatch = (conn, user) => items.autoMatch(conn, user);

async function runAutoMatch(id, user) {
  const conn = await connections.load(id, 'tally');
  const made = await autoMatch(conn, user);
  await connections.log(conn, { action: 'auto_match', message: `${made} item${made === 1 ? '' : 's'} matched automatically`, count: made, user });
  if (made) await require('./postingService').recheckBlocked(conn);
  return { matched: made };
}

// ------------------------------------------------------------ stock comparison

// Tally's closing quantity next to ours, per mapped Tally item. Tally's
// figure is for the whole company, so ours is summed over every warehouse
// of the linked units.
async function stockComparison(id, user) {
  const conn = await connections.load(id, 'tally');
  conn.units.forEach((u) => assertUnitAccess(user, u));
  const [externals, links] = await Promise.all([
    ExternalItem.find({ connection: conn._id, active: true, quantityAt: { $exists: true } }).lean(),
    ExternalItemLink.find({ connection: conn._id }).populate('product', 'code name unit uom').lean(),
  ]);
  const products = links.map((l) => l.product?._id).filter(Boolean);
  const balances = await Inventory.aggregate([
    { $match: { product: { $in: products } } },
    { $group: { _id: '$product', quantity: { $sum: '$quantity' } } },
  ]);
  const qtyBy = new Map(balances.map((b) => [String(b._id), b.quantity]));
  const linksBy = new Map();
  for (const l of links) {
    if (!l.product) continue;
    if (!linksBy.has(l.externalId)) linksBy.set(l.externalId, []);
    linksBy.get(l.externalId).push(l.product);
  }
  const rows = externals.map((e) => {
    const ours = linksBy.get(e.externalId) || [];
    const stockflow = ours.length ? ours.reduce((s, p) => s + (qtyBy.get(String(p._id)) || 0), 0) : null;
    const difference = stockflow === null ? null : Math.round((e.quantity - stockflow) * 1000) / 1000;
    return { tallyItem: e.externalId, tallyUnit: e.baseUnit, tally: e.quantity, stockflow, difference, items: ours.map((p) => ({ _id: p._id, code: p.code, name: p.name, uom: p.uom })), unitDiffers: ours.some((p) => !xml.sameUnit(p.uom, e.baseUnit)), status: stockflow === null ? 'unmapped' : Math.abs(difference) < 1e-6 ? 'match' : 'different' };
  });
  rows.sort((a, b) => (a.status === b.status ? a.tallyItem.localeCompare(b.tallyItem) : ['different', 'unmapped', 'match'].indexOf(a.status) - ['different', 'unmapped', 'match'].indexOf(b.status)));
  return {
    readAt: conn.bridge?.lastStockReadAt || null,
    company: conn.external?.account || null,
    rows,
    counts: { match: rows.filter((r) => r.status === 'match').length, different: rows.filter((r) => r.status === 'different').length, unmapped: rows.filter((r) => r.status === 'unmapped').length },
  };
}

const csvCell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

// Turns Tally's figures into a normal stock-count import (the same preview,
// review and apply as a CSV file). Because Tally's figure is company-wide,
// the chosen warehouse gets "Tally total minus what the unit's other
// warehouses hold", so the unit total ends up equal to Tally's. Movements from
// this import are never posted back to Tally.
async function createStockCount(id, { warehouse, onlyDifferent = true }, user) {
  const conn = await connections.load(id, 'tally');
  if (conn.units.length !== 1) throw AppError.badRequest('Tally gives one figure for the whole company, so a stock count can only be made when this connection covers exactly one unit', 'MULTI_UNIT_CONNECTION');
  const unit = conn.units[0];
  assertUnitAccess(user, unit);
  const wh = await Warehouse.findOne({ _id: warehouse, unit }).lean();
  if (!wh) throw AppError.badRequest('Pick a warehouse of the linked unit', 'WAREHOUSE_MISMATCH');
  const comparison = await stockComparison(id, user);
  const wanted = comparison.rows.filter((r) => r.status === 'different' || (!onlyDifferent && r.status === 'match'));
  // Copying "500" from a Kg item into a pcs item would be wrong, so mappings
  // with different units are left out and named in the sync history.
  const rows = wanted.filter((r) => !r.unitDiffers);
  const leftOut = wanted.filter((r) => r.unitDiffers).map((r) => r.tallyItem);
  if (!rows.length) {
    throw AppError.badRequest(leftOut.length
      ? `Only items whose units differ from Tally are different (${leftOut.join(', ')}) - fix those mappings first`
      : 'StockFlow already matches Tally for every mapped item - nothing to count', 'NOTHING_TO_IMPORT');
  }
  const lines = [['Item code', 'Warehouse', 'Quantity', 'Item name'].join(',')];
  for (const r of rows) {
    const product = r.items[0];
    const elsewhere = await Inventory.aggregate([
      { $match: { product: new mongoose.Types.ObjectId(String(product._id)), warehouse: { $ne: wh._id } } },
      { $group: { _id: null, q: { $sum: '$quantity' } } },
    ]);
    const target = Math.round((r.tally - (elsewhere[0]?.q || 0)) * 1000) / 1000;
    lines.push([product.code, wh.code, target, product.name].map(csvCell).join(','));
  }
  const stamp = clock.now().toISOString().slice(0, 16).replace('T', ' ');
  const imp = await imports.createImport({ buffer: Buffer.from(`${lines.join('\n')}\n`), originalName: `Tally stock - ${conn.external?.account || conn.name} - ${stamp}.csv`, unit, source: 'tally' }, user);
  await connections.log(conn, { action: 'stock_count', message: `Stock count ${imp.number} prepared from Tally figures (${rows.length} items). Review and confirm it on the Stock import screen.${leftOut.length ? ` Left out because the units differ: ${leftOut.join(', ')}.` : ''}`, status: leftOut.length ? 'warning' : 'ok', count: rows.length, user });
  return imp;
}

// ------------------------------------------------------------ bridge side

// The bridge proves itself with a pairing code once and gets a long random
// token back. Only the token's hash is stored.
async function pair({ code, machineName, bridgeVersion }) {
  const hash = sha256(normaliseCode(code));
  const conn = await runAsSystem(() => IntegrationConnection.findOne({ provider: 'tally', 'bridge.pairingCodeHash': hash }));
  if (!conn || !conn.bridge.pairingExpiresAt || conn.bridge.pairingExpiresAt < clock.now()) {
    throw AppError.unauthorized('That pairing code is wrong or has expired. Make a new one in StockFlow under Integrations > Tally.');
  }
  const token = `sfb_${randomToken(32)}`;
  const replaced = Boolean(conn.bridge.tokenHash);
  conn.bridge.tokenHash = sha256(token);
  conn.bridge.tokenIssuedAt = clock.now();
  conn.bridge.pairingCodeHash = undefined;
  conn.bridge.pairingExpiresAt = undefined;
  conn.bridge.machineName = machineName;
  conn.bridge.bridgeVersion = bridgeVersion;
  conn.status = 'connected';
  conn.health = { ...(conn.health?.toObject?.() || conn.health || {}), lastSeenAt: clock.now() };
  await runAsSystem(() => conn.save());
  const { withTenant } = require('../../security/tenantContext');
  await withTenant(conn.tenant, async () => {
    await audit.record({ action: 'tally.bridge.pair', entity: 'IntegrationConnection', entityId: conn._id, summary: `Tally Bridge on ${machineName || 'a PC'} paired with "${conn.name}"${replaced ? ' (replaced the previous bridge)' : ''}` });
    await connections.log(conn, { action: 'pair', message: `Bridge ${bridgeVersion || ''} on ${machineName || 'unknown PC'} paired${replaced ? '; the previous bridge was signed out' : ''}` });
  });
  return { token, connection: { id: conn._id, name: conn.name, company: conn.external?.account || null }, heartbeatSeconds: HEARTBEAT_SECONDS };
}

const bridgeSettings = (conn) => ({
  company: conn.external?.account || null,
  heartbeatSeconds: HEARTBEAT_SECONDS,
  postingEnabled: conn.enabled && conn.settings?.postingEnabled !== false,
});

async function heartbeat(conn, report) {
  const update = {
    'health.lastSeenAt': clock.now(),
    'bridge.tallyReachable': report.tallyReachable,
    'bridge.tallyProduct': report.tallyProduct,
    'bridge.tallyVersion': report.tallyVersion,
    'bridge.bridgeVersion': report.bridgeVersion,
    'bridge.machineName': report.machineName,
    mode: /simulat/i.test(report.tallyProduct || '') ? 'simulated' : 'live',
  };
  if (report.companies) update['bridge.tallyCompanies'] = report.companies.slice(0, 50);
  // With exactly one company open in Tally there is nothing to choose.
  if (!conn.external?.account && report.companies?.length === 1) update['external.account'] = report.companies[0];
  if (conn.status !== 'disabled') update.status = report.tallyReachable === false ? 'error' : 'connected';
  if (report.tallyReachable === false && conn.bridge?.tallyReachable !== false) {
    await connections.log(conn, { action: 'heartbeat', status: 'error', message: report.error || 'The bridge cannot reach Tally on this PC. Is TallyPrime open with the company loaded?' });
    await connections.markFailure(conn, report.error || 'Tally not reachable');
  } else if (report.tallyReachable && conn.bridge?.tallyReachable === false) {
    await connections.log(conn, { action: 'heartbeat', message: 'Tally is reachable again' });
  }
  // Hand over the waiting commands and clear exactly those.
  const fresh = await IntegrationConnection.findOneAndUpdate({ _id: conn._id }, { $set: update }, { new: false });
  const commands = fresh?.bridge?.commands || [];
  if (commands.length) await IntegrationConnection.updateOne({ _id: conn._id }, { $pull: { 'bridge.commands': { $in: commands } } });
  const after = await IntegrationConnection.findById(conn._id);
  const { TallyPosting } = require('../../models');
  const waiting = await TallyPosting.countDocuments({ connection: conn._id, status: { $in: ['pending', 'failed'] } });
  return { commands, settings: bridgeSettings(after), waitingPostings: waiting };
}

// Item and godown lists from Tally. Items no longer in Tally are kept but
// marked inactive, so their mappings show up as "missing in Tally".
async function receiveMasters(conn, { company, items: list, godowns }) {
  if (conn.external?.account && company && company !== conn.external.account) {
    throw AppError.conflict(`The bridge read "${company}" but this connection uses "${conn.external.account}"`, 'COMPANY_MISMATCH');
  }
  const now = clock.now();
  const saved = await items.saveExternalItems(conn, list.map((i) => ({ externalId: i.name, name: i.name, group: i.group, baseUnit: i.baseUnit })));
  await IntegrationConnection.updateOne({ _id: conn._id }, { $set: { 'bridge.lastMastersAt': now, 'settings.tallyGodowns': godowns } });
  const matched = await autoMatch(conn);
  await connections.log(conn, {
    action: 'masters',
    message: `${list.length} stock items and ${godowns.length} godowns read from Tally; ${matched} matched automatically${saved.removed ? `; ${saved.removed} no longer in Tally` : ''}`,
    count: list.length,
  });
  await connections.markSuccess(conn);
  if (matched) await require('./postingService').recheckBlocked(conn);
  return { items: list.length, godowns: godowns.length, matched, removed: saved.removed };
}

// Closing quantities from Tally, kept next to the item for comparison.
async function receiveStock(conn, { company, items: list, readAt }) {
  if (conn.external?.account && company && company !== conn.external.account) {
    throw AppError.conflict(`The bridge read "${company}" but this connection uses "${conn.external.account}"`, 'COMPANY_MISMATCH');
  }
  const at = readAt ? new Date(readAt) : clock.now();
  const ops = list.map((i) => ({
    updateOne: {
      filter: { connection: conn._id, externalId: i.name },
      update: { $set: { quantity: i.quantity, rate: i.rate, quantityAt: at, lastSeenAt: at, active: true, ...(i.baseUnit ? { baseUnit: i.baseUnit } : {}) }, $setOnInsert: { name: i.name } },
      upsert: true,
    },
  }));
  for (let i = 0; i < ops.length; i += 1000) await ExternalItem.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
  await IntegrationConnection.updateOne({ _id: conn._id }, { $set: { 'bridge.lastStockReadAt': at } });
  await connections.log(conn, { action: 'stock_read', message: `Closing stock of ${list.length} items read from Tally`, count: list.length });
  await connections.markSuccess(conn);
  return { items: list.length };
}

async function bridgeLog(conn, { level, message }) {
  await connections.log(conn, { action: 'bridge', status: level === 'error' ? 'error' : level === 'warning' ? 'warning' : 'ok', message });
  if (level === 'error') await connections.markFailure(conn, message);
  return { logged: true };
}

module.exports = {
  FAMILIES,
  DEFAULT_VOUCHER_TYPES,
  COMMANDS,
  PAIRING_MINUTES,
  normaliseCode,
  newPairingCode,
  voucherTypes,
  godownFor,
  list,
  get,
  create,
  newPairing,
  revokeBridge,
  updateSettings,
  queueCommand,
  remove,
  itemMap,
  tallyItems,
  setLink,
  autoMatch,
  runAutoMatch,
  stockComparison,
  createStockCount,
  pair,
  heartbeat,
  receiveMasters,
  receiveStock,
  bridgeLog,
};
