// Brings a sales channel's order into StockFlow and keeps it in step.
//
// Connectors translate their own order format into this shape:
//   {
//     externalOrderId,              // the channel's id, unique on that channel
//     status: 'open' | 'shipped' | 'cancelled' | 'returned',
//     lines: [{ externalId, sku, quantity, unitPrice }],
//     returnLines: [{ externalId, sku, quantity, condition }]   // optional;
//                   quantities are totals returned so far; a line
//                   without sku fits a one-line order
//     customerName, placedAt, updatedAt
//   }
// and the stock side is done by inventory/channelOrderService.js, which
// already reserves, dispatches, cancels and returns safely.
//
// The same order arrives many times (every poll, every webhook, provider
// retries). Each step only runs when the StockFlow order is in the state
// before it, and each carries an event id made from the channel and order,
// so repeating any of this changes nothing.

const { ChannelOrder, ExternalItemLink } = require('../../models');
const channelOrders = require('../../inventory/channelOrderService');
const AppError = require('../../utils/AppError');
const registry = require('./registry');

const OPEN = ['reserved', 'short'];
const SENT = ['dispatched', 'partially_returned'];

function orderUnit(conn) {
  const unit = conn.settings?.orderUnit || conn.units[0];
  if (!unit) throw AppError.badRequest('This connection has no business unit to take orders into', 'NO_UNIT');
  return unit;
}

// Lines carry the channel's listing id and the seller SKU. A mapped listing
// decides the item; otherwise the SKU is matched to the company SKU or item
// code by channelOrderService.
async function resolveLines(conn, unit, lines) {
  const ids = lines.map((l) => l.externalId).filter(Boolean);
  const links = ids.length ? await ExternalItemLink.find({ connection: conn._id, unit, externalId: { $in: ids } }).select('externalId product').lean() : [];
  const productOf = new Map(links.map((l) => [l.externalId, l.product]));
  return lines.map((l) => {
    const product = l.externalId ? productOf.get(l.externalId) : null;
    return product
      ? { product, sku: l.sku, quantity: l.quantity, unitPrice: l.unitPrice }
      : { sku: l.sku || l.externalId, quantity: l.quantity, unitPrice: l.unitPrice };
  });
}

// Returns what happened: 'created', 'short', 'dispatched', 'cancelled',
// 'returned', 'unchanged', 'ignored', or 'needs_attention' (with a note).
async function applyOrder(conn, o) {
  const def = registry.get(conn.provider);
  const channel = def.orderChannel;
  if (!channel) throw new Error(`${def.label} has no orderChannel`);
  const externalOrderId = String(o.externalOrderId).trim();
  const event = (step) => `${conn.provider}:${externalOrderId}:${step}`;
  const ref = { channel, externalOrderId };
  const steps = [];

  let order = await ChannelOrder.findOne(ref).lean();
  if (!order) {
    // Cancelled before we ever saw it: nothing was held, nothing to do.
    if (o.status === 'cancelled') return { outcome: 'ignored', steps };
    // A return report with no order lines (Flipkart's returns API names
    // only the order item) cannot create an order StockFlow never saw.
    if (o.status === 'returned' && !(o.lines || []).length) return { outcome: 'ignored', steps };
    const unit = orderUnit(conn);
    const res = await channelOrders.ingestOrder({
      channel,
      externalOrderId,
      unit,
      warehouse: conn.settings?.orderWarehouse || undefined,
      lines: await resolveLines(conn, unit, o.lines || []),
      customerName: o.customerName,
      placedAt: o.placedAt,
      eventId: event('received'),
    });
    order = res.order.toObject ? res.order.toObject() : res.order;
    if (!res.duplicate) steps.push(res.short ? 'short' : 'created');
  }

  if (['shipped', 'returned'].includes(o.status) && OPEN.includes(order.status)) {
    try {
      order = (await channelOrders.dispatchOrder(ref, { eventId: event('dispatched') })).order;
      steps.push('dispatched');
    } catch (err) {
      // Typically a short order that shipped from stock we never had on
      // record. The channel has shipped; a person has to sort out the count.
      if (err.code !== 'INSUFFICIENT_STOCK') throw err;
      return { outcome: 'needs_attention', steps, note: `Shipped on ${def.label} but StockFlow does not have the stock: ${err.message}` };
    }
  }

  if (o.status === 'cancelled') {
    if (OPEN.includes(order.status)) {
      order = (await channelOrders.cancelOrder(ref, { eventId: event('cancelled'), reason: `Cancelled on ${def.label}` })).order;
      steps.push('cancelled');
    } else if (SENT.includes(order.status)) {
      return { outcome: 'needs_attention', steps, note: `Cancelled on ${def.label} after it was dispatched. Record a return when the goods come back.` };
    }
  }

  // Return quantities are running totals for the order ("2 returned so
  // far"), as channels report them; only the part StockFlow has not yet
  // booked is returned now. Without return lines the whole order came back.
  // The event id carries the running total, so a repeated report is a no-op
  // and a later, second return is still applied.
  if (o.status === 'returned' && SENT.includes(order.status)) {
    const wanted = o.returnLines?.length ? o.returnLines : null;
    let total = 0;
    const lines = order.lines
      .map((l) => {
        // A SKU can appear in several refunds; they add up.
        const matches = (wanted || []).filter((r) => (r.sku && String(r.sku).toUpperCase() === String(l.sku).toUpperCase())
          || (r.product && String(r.product) === String(l.product))
          // No SKU on the return and only one line to return it from.
          || (!r.sku && !r.product && order.lines.length === 1));
        const match = matches[0];
        const reported = matches.reduce((sum, r) => sum + (Number(r.quantity) || 0), 0);
        const target = wanted ? Math.min(l.dispatchedQuantity, reported) : l.dispatchedQuantity;
        total += Math.max(target, l.returnedQuantity);
        const qty = target - l.returnedQuantity;
        return qty > 0 ? { lineId: l._id, quantity: qty, condition: match?.condition === 'damaged' ? 'damaged' : 'good' } : null;
      })
      .filter(Boolean);
    if (lines.length) {
      const res = await channelOrders.returnOrder(ref, { lines, eventId: `${event('returned')}:${total}`, note: `Returned on ${def.label}` });
      order = res.order;
      if (!res.duplicate) steps.push('returned');
    }
  }

  return { outcome: steps.at(-1) || 'unchanged', steps };
}

module.exports = { applyOrder, resolveLines };
