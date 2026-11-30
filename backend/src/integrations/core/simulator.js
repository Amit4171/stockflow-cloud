// Simulated mode: a pretend shop that behaves like the real one.
//
// Every API connector runs in Simulated mode until someone has a real
// account (Pending External Configuration). The connector's createClient
// returns simulator.createClient(ctx, def) in that mode, and everything
// else - the sync engine, item mapping, stock push, order import, webhooks,
// retries, history - runs exactly as it will in live mode. Only the far end
// is pretend.
//
// The pretend shop (models/SimulatedChannel.js, one per connection):
//   - listings: made from the connection's own items with a company SKU
//     (so automatic matching has something to match), plus one listing that
//     matches nothing, as real shops always have
//   - stock: each pushStock call stores the figure, so the screen can show
//     "what the shop now says"; an archived listing refuses updates
//   - orders: one open order to start with; more are made on request
//     (simulate()), and reach StockFlow through a signed webhook when the
//     connector supports webhooks, or the next order fetch otherwise
//
// Webhooks are signed with a per-connection secret derived from
// ENCRYPTION_KEY (HMAC-SHA256, base64, header x-simulator-signature) and go
// through the real public receiver, so signature checks, storage, the queue
// and order processing are all exercised.

const crypto = require('crypto');
const { IntegrationConnection, Product, SimulatedChannel } = require('../../models');
const { deriveSecret, safeEqual } = require('../../security/crypto');
const AppError = require('../../utils/AppError');
const clock = require('../../utils/clock');

const MAX_LISTINGS = 12;
const KEEP_ORDERS = 200;
const CUSTOMERS = ['Asha Rao', 'Vikram Shetty', 'Meera Iyer', 'Rahul Nair', 'Fatima Khan', 'Arjun Patel', 'Divya Menon', 'Karan Gill'];
const EVENTS = ['new_order', 'ship_order', 'cancel_order', 'return_order', 'archive_listing', 'restore_listing'];
const HEADER = { signature: 'x-simulator-signature', topic: 'x-simulator-topic', id: 'x-simulator-event-id' };

const secretFor = (connectionId) => deriveSecret(`simulated-webhook:${connectionId}`);
const sign = (rawBody, secret) => crypto.createHmac('sha256', secret).update(rawBody).digest('base64');

const plain = (o) => JSON.parse(JSON.stringify(o));

// Ids in the provider's own shape when the connector says how (a Shopify
// variant id, an Amazon order number), so its real parser can read them.
const listingId = (def, n) => (def?.simulator?.listingId ? def.simulator.listingId(n) : `SIM-L${n}`);
const orderId = (def, no) => (def?.simulator?.orderId ? def.simulator.orderId(no) : `SIM-${no}`);

// The pretend shop of a connection, created on first use.
async function storeFor(connectionId, def) {
  const existing = await SimulatedChannel.findOne({ connection: connectionId }).lean();
  if (existing) return existing;
  const conn = await IntegrationConnection.findById(connectionId).select('units').lean();
  if (!conn) throw AppError.notFound('Connection');
  const products = await Product.find({ unit: { $in: conn.units }, active: true, catalogKey: { $exists: true, $nin: [null, ''] }, type: { $ne: 'raw_material' } })
    .sort({ catalogKey: 1 }).select('name catalogKey uom').lean();
  const seen = new Set();
  const listings = [];
  for (const p of products) {
    if (seen.has(p.catalogKey) || listings.length >= MAX_LISTINGS) continue;
    seen.add(p.catalogKey);
    listings.push({ externalId: listingId(def, listings.length + 1), name: p.name, sku: p.catalogKey, baseUnit: p.uom || 'pcs', quantity: 0 });
  }
  listings.push({ externalId: listingId(def, listings.length + 1), name: 'Gift wrapping (shop service)', sku: 'SIM-GIFT-WRAP', baseUnit: 'pcs', quantity: 0 });
  const now = clock.now();
  const first = listings[0];
  const orders = first.sku === 'SIM-GIFT-WRAP' ? [] : [{
    externalOrderId: orderId(def, 1000),
    status: 'open',
    lines: [{ externalId: first.externalId, sku: first.sku, quantity: 1, unitPrice: 499 }],
    customerName: CUSTOMERS[0],
    placedAt: new Date(now.getTime() - 60 * 60 * 1000),
    updatedAt: new Date(now.getTime() - 60 * 60 * 1000),
  }];
  try {
    return (await SimulatedChannel.create({ connection: connectionId, listings, orders })).toObject();
  } catch (err) {
    // Two first calls at once: the other one made it.
    if (err.code === 11000) return SimulatedChannel.findOne({ connection: connectionId }).lean();
    throw err;
  }
}

const toOrder = (o) => ({
  externalOrderId: o.externalOrderId,
  status: o.status,
  lines: o.lines.map(({ externalId, sku, quantity, unitPrice }) => ({ externalId, sku, quantity, unitPrice })),
  customerName: o.customerName,
  placedAt: o.placedAt,
  updatedAt: o.updatedAt,
});

// ------------------------------------------------------------------ client

// `webhooks` lets a connector use its real signature check and payload
// parser in Simulated mode ({ verifyWebhook, parseWebhook }, built with
// secretFor(connectionId)), paired with def.simulator.encodeWebhook, which
// writes events in that provider's format. Without it the simulator's own
// simple format is used.
function createClient(ctx, def, webhooks = null) {
  const id = ctx.connectionId;
  const secret = secretFor(id);
  const client = {
    async testConnection() {
      const store = await storeFor(id, def);
      return {
        account: `Simulated ${def.label}`,
        message: `Simulated ${def.label} answered: ${store.listings.length} listings, ${store.orders.length} orders`,
      };
    },

    async fetchItems() {
      const store = await storeFor(id, def);
      return store.listings.map((l) => ({ externalId: l.externalId, name: l.name, sku: l.sku, baseUnit: l.baseUnit, quantity: l.quantity }));
    },

    async pushStock(updates) {
      const store = await storeFor(id, def);
      const byId = new Map(store.listings.map((l) => [l.externalId, l]));
      const now = clock.now();
      const results = [];
      const ops = [];
      for (const u of updates) {
        const l = byId.get(u.externalId);
        if (!l) results.push({ externalId: u.externalId, ok: false, error: `No listing ${u.externalId} on the simulated ${def.label}` });
        else if (l.archived) results.push({ externalId: u.externalId, ok: false, error: `Listing ${u.externalId} is archived on the simulated ${def.label}` });
        else {
          results.push({ externalId: u.externalId, ok: true });
          ops.push({ updateOne: { filter: { _id: store._id, 'listings.externalId': u.externalId }, update: { $set: { 'listings.$.quantity': u.quantity, 'listings.$.quantityAt': now } } } });
        }
      }
      if (ops.length) await SimulatedChannel.bulkWrite(ops, { ordered: false });
      return results;
    },

    async fetchOrders({ since }) {
      const store = await storeFor(id, def);
      const list = store.orders.filter((o) => new Date(o.updatedAt) > since).sort((a, b) => new Date(a.updatedAt) - new Date(b.updatedAt));
      return { orders: list.map(toOrder), cursor: list.length ? new Date(list.at(-1).updatedAt) : since };
    },

    verifyWebhook({ headers, rawBody }) {
      const got = headers[HEADER.signature];
      return Boolean(got) && safeEqual(got, sign(rawBody, secret));
    },

    parseWebhook({ headers, body }) {
      const topic = String(headers[HEADER.topic] || '');
      const eventId = headers[HEADER.id];
      if (!topic.startsWith('orders/') || !body?.order) return { eventId, topic, ignore: true, ignoreReason: 'not an order event' };
      return { eventId, topic, orders: [body.order] };
    },
  };
  return webhooks ? { ...client, verifyWebhook: webhooks.verifyWebhook, parseWebhook: webhooks.parseWebhook } : client;
}

// ------------------------------------------------------------------ events

async function bump(store, filter, set) {
  const res = await SimulatedChannel.updateOne({ _id: store._id, ...filter }, { $set: set });
  return res.modifiedCount === 1;
}

// Makes something happen on the pretend shop. Returns { topic, order? ,
// listing? } describing it; the caller delivers order events to StockFlow.
async function simulate(connectionId, event, def) {
  if (!EVENTS.includes(event)) throw AppError.badRequest(`Unknown simulated event "${event}"`, 'VALIDATION_ERROR');
  const store = await storeFor(connectionId, def);
  const now = clock.now();
  const open = store.orders.filter((o) => o.status === 'open');
  const shipped = store.orders.filter((o) => o.status === 'shipped');
  const oldest = (list) => [...list].sort((a, b) => new Date(a.placedAt) - new Date(b.placedAt))[0];
  const nothing = (what) => AppError.conflict(`The simulated ${def.label} has no ${what}`, 'NOTHING_TO_SIMULATE');

  if (event === 'new_order') {
    const sellable = store.listings.filter((l) => !l.archived && l.sku !== 'SIM-GIFT-WRAP');
    if (!sellable.length) throw nothing('listings to order (give the connection\'s items a company SKU)');
    const counter = await SimulatedChannel.findOneAndUpdate({ _id: store._id }, { $inc: { nextOrderNo: 1 } }, { new: false }).lean();
    const no = counter.nextOrderNo;
    // Prefer listings the shop shows in stock, like real buyers do.
    const inStock = sellable.filter((l) => l.quantity > 0);
    const pool = inStock.length ? inStock : sellable;
    const pick = pool[no % pool.length];
    const second = pool.length > 2 && no % 3 === 0 ? pool[(no + 1) % pool.length] : null;
    const qty = (l) => (l.quantity >= 6 ? 2 : 1);
    const order = {
      externalOrderId: orderId(def, no),
      status: 'open',
      lines: [pick, second].filter(Boolean).map((l, i) => ({ externalId: l.externalId, sku: l.sku, quantity: qty(l), unitPrice: 299 + ((no + i) % 5) * 100 })),
      customerName: CUSTOMERS[no % CUSTOMERS.length],
      placedAt: now,
      updatedAt: now,
    };
    await SimulatedChannel.updateOne({ _id: store._id }, { $push: { orders: { $each: [order], $slice: -KEEP_ORDERS } } });
    return { topic: 'orders/create', order: toOrder(order) };
  }

  if (['ship_order', 'cancel_order', 'return_order'].includes(event)) {
    const [list, to, topic, what] = {
      ship_order: [open, 'shipped', 'orders/fulfilled', 'open order to ship'],
      cancel_order: [open, 'cancelled', 'orders/cancelled', 'open order to cancel'],
      return_order: [shipped, 'returned', 'orders/returned', 'shipped order to return'],
    }[event];
    const target = oldest(list);
    if (!target) throw nothing(what);
    const from = target.status;
    if (!(await bump(store, { orders: { $elemMatch: { externalOrderId: target.externalOrderId, status: from } } }, { 'orders.$.status': to, 'orders.$.updatedAt': now }))) {
      throw AppError.conflict('That order changed at the same moment - try again', 'CONFLICT');
    }
    return { topic, order: toOrder({ ...target, status: to, updatedAt: now }) };
  }

  // archive_listing / restore_listing: lets a person see a refused stock update.
  const archive = event === 'archive_listing';
  const target = store.listings.find((l) => l.archived !== archive && l.sku !== 'SIM-GIFT-WRAP');
  if (!target) throw nothing(archive ? 'listing left to archive' : 'archived listing');
  await bump(store, { 'listings.externalId': target.externalId }, { 'listings.$.archived': archive });
  return { topic: archive ? 'listings/archived' : 'listings/restored', listing: { externalId: target.externalId, name: target.name, sku: target.sku } };
}

// The signed request the pretend shop would send for an event, in the
// provider's own format when the connector can write it.
function webhookRequest(connectionId, { topic, order }, def) {
  if (typeof def?.simulator?.encodeWebhook === 'function') return def.simulator.encodeWebhook({ topic, order }, secretFor(connectionId));
  const body = Buffer.from(JSON.stringify({ order }));
  const eventId = `sim:${topic}:${order.externalOrderId}:${new Date(order.updatedAt).getTime()}`;
  return {
    headers: { 'content-type': 'application/json', [HEADER.topic]: topic, [HEADER.id]: eventId, [HEADER.signature]: sign(body, secretFor(connectionId)) },
    rawBody: body,
  };
}

// What the Simulator panel shows.
async function view(connectionId, def) {
  const store = plain(await storeFor(connectionId, def));
  return {
    listings: store.listings,
    orders: store.orders.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt)).slice(0, 25),
    events: EVENTS,
  };
}

const reset = (connectionId) => SimulatedChannel.deleteOne({ connection: connectionId });

module.exports = { createClient, simulate, webhookRequest, view, reset, secretFor, sign, EVENTS, HEADER };
