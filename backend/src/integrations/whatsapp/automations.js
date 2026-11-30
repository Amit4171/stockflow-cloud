// What makes StockFlow send WhatsApp messages on its own.
//
//   Dispatch notice  - salesService publishes 'sales.dispatched' after the
//                      dispatch is committed; the customer gets the dispatch
//                      template. Events are a speed-up (events/index.js), so
//                      the hourly run also looks at orders dispatched in the
//                      last DISPATCH_CATCH_UP_HOURS hours (but never before
//                      the notices were switched on) and sends any notice a
//                      restart may have lost. A dedupe key per order keeps it
//                      to one notice.
//   Payment reminder - once a day, unpaid invoices whose due date is N days
//                      away or past, for each N in "Reminder days". One per
//                      invoice per N.
//   Stock alert      - once a day, the items at or below their reorder level
//                      in each of the connection's units, to the team numbers.
//
// "Once a day" means: the first hourly run at or after the connection's send
// hour (India time); the dedupe keys carry the date, so later runs that day
// add nothing. Messages only go to contacts with a WhatsApp opt-in; a
// contact with a number but no opt-in gets a `skipped` row saying so.

const { IntegrationConnection, SalesOrder, Invoice, BusinessUnit } = require('../../models');
const queue = require('../../queues');
const events = require('../../events');
const clock = require('../../utils/clock');
const logger = require('../../utils/logger');
const { runAsSystem, withTenant } = require('../../security/tenantContext');
const registry = require('../core/registry');
const connections = require('../core/connections');
const { settingsOf } = require('../core/syncEngine');
const stockService = require('../../inventory/stockService');
const messages = require('./messages');
const { displayNumber } = require('./contacts');

const RUN_JOB = 'whatsapp.automations';
const DISPATCH_CATCH_UP_HOURS = 3;
const IST_OFFSET_MS = 330 * 60 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const LOW_STOCK_LISTED = 5;
// What a person with every unit may see - the stock alert covers the
// connection's units, whoever set it up.
const SYSTEM_READER = { role: 'admin', units: [] };

// India-time calendar helpers.
const istDate = (d) => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
const istHour = (d) => new Date(d.getTime() + IST_OFFSET_MS).getUTCHours();
const istDayStart = (yyyyMmDd) => new Date(Date.parse(`${yyyyMmDd}T00:00:00Z`) - IST_OFFSET_MS);
const formatDate = (d) => new Date(d.getTime() + IST_OFFSET_MS).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const formatMoney = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// WhatsApp refuses template values with new lines, tabs or more than four spaces in a row.
const oneLine = (s, max = 900) => String(s ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim().slice(0, max);

const reminderOffsets = (value) => String(value || '').split(/[\s,]+/).filter(Boolean).map(Number).filter(Number.isInteger);
const teamNumbers = (value) => String(value || '').split(/[\s,]+/).filter((n) => /^\d{8,15}$/.test(n));

function whatsappDef() {
  return registry.get('whatsapp');
}

function contactOf(kind, doc) {
  return { kind, id: doc._id, name: oneLine(doc.name, 160) };
}

// ---- dispatch notice ----

async function notifyDispatch(orderId) {
  const order = await SalesOrder.findById(orderId).populate('customer', 'code name whatsapp').lean();
  if (!order || !['dispatched', 'invoiced'].includes(order.status)) return null;
  const conn = await messages.connectionForUnit(order.unit);
  if (!conn) return null;
  const settings = settingsOf(conn, whatsappDef());
  const customer = order.customer;
  if (!settings.dispatchEnabled || !customer?.whatsapp?.number) return null;
  return messages.queueMessage({
    conn,
    purpose: 'order_dispatched',
    to: customer.whatsapp.number,
    contact: contactOf('customer', customer),
    template: settings.dispatchTemplate,
    language: settings.language,
    variables: [oneLine(customer.name), order.number, oneLine(await messages.companyName())],
    related: { kind: 'SalesOrder', id: order._id, number: order.number },
    dedupeKey: `dispatch:${order._id}`,
    consent: Boolean(customer.whatsapp.optIn),
  });
}

// 'sales.dispatched' listener. Errors are logged by the event bus.
async function onDispatched({ tenant, orderId }) {
  if (!tenant || !orderId) return;
  await withTenant(tenant, async () => {
    // Quick way out for the many companies without WhatsApp.
    if (!(await IntegrationConnection.exists({ provider: 'whatsapp', enabled: true, status: 'connected' }))) return;
    await notifyDispatch(orderId);
  });
}

async function catchUpDispatches(conn, settings, now) {
  // Never orders dispatched before the notices were switched on.
  const enabledAt = settings.dispatchEnabledAt ? new Date(settings.dispatchEnabledAt) : now;
  const since = new Date(Math.max(now.getTime() - DISPATCH_CATCH_UP_HOURS * 3600 * 1000, enabledAt.getTime()));
  const orders = await SalesOrder.find({ unit: { $in: conn.units }, dispatchedAt: { $gte: since }, status: { $in: ['dispatched', 'invoiced'] } }).select('_id').lean();
  let queued = 0;
  for (const o of orders) {
    const res = await notifyDispatch(o._id);
    if (res?.created && res.message.status !== 'skipped') queued += 1;
  }
  return queued;
}

// ---- payment reminders ----

async function paymentReminders(conn, settings, today) {
  const company = oneLine(await messages.companyName());
  const todayStart = istDayStart(today);
  let queued = 0;
  for (const offset of reminderOffsets(settings.reminderDays)) {
    // offset -3: due three days from today; offset 7: was due a week ago.
    const dueStart = new Date(todayStart.getTime() - offset * DAY_MS);
    const invoices = await Invoice.find({ unit: { $in: conn.units }, status: 'unpaid', dueDate: { $gte: dueStart, $lt: new Date(dueStart.getTime() + DAY_MS) } })
      .populate('customer', 'code name whatsapp').select('number total dueDate customer').lean();
    for (const inv of invoices) {
      const customer = inv.customer;
      if (!customer?.whatsapp?.number) continue;
      const res = await messages.queueMessage({
        conn,
        purpose: 'payment_reminder',
        to: customer.whatsapp.number,
        contact: contactOf('customer', customer),
        template: settings.reminderTemplate,
        language: settings.language,
        variables: [oneLine(customer.name), inv.number, formatMoney(inv.total), company, formatDate(new Date(inv.dueDate))],
        related: { kind: 'Invoice', id: inv._id, number: inv.number },
        dedupeKey: `reminder:${inv._id}:${offset}`,
        consent: Boolean(customer.whatsapp.optIn),
      });
      if (res.created && res.message.status !== 'skipped') queued += 1;
    }
  }
  return queued;
}

// ---- stock alert ----

function lowStockText(rows) {
  const qty = (n) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: 3 });
  const listed = rows.slice(0, LOW_STOCK_LISTED).map((r) => `${r.product.code} ${r.product.name} (${qty(r.available)}${r.product.uom ? ` ${r.product.uom}` : ''} left)`);
  const more = rows.length > LOW_STOCK_LISTED ? `, and ${rows.length - LOW_STOCK_LISTED} more` : '';
  return oneLine(`${listed.join(', ')}${more}.`);
}

async function lowStockAlert(conn, settings, today) {
  const numbers = teamNumbers(settings.teamNumbers);
  if (!numbers.length) return 0;
  const units = await BusinessUnit.find({ _id: { $in: conn.units }, active: { $ne: false } }).select('code name').lean();
  let queued = 0;
  for (const unit of units) {
    const rows = await stockService.lowStock({ unit: String(unit._id) }, SYSTEM_READER);
    if (!rows.length) continue;
    for (const to of numbers) {
      const res = await messages.queueMessage({
        conn,
        purpose: 'low_stock',
        to,
        contact: { kind: 'staff', name: displayNumber(to) },
        template: settings.lowStockTemplate,
        language: settings.language,
        variables: [oneLine(`${unit.name} (${unit.code})`), String(rows.length), lowStockText(rows)],
        related: { kind: 'BusinessUnit', id: unit._id, number: unit.code },
        dedupeKey: `lowstock:${unit._id}:${to}:${today}`,
      });
      if (res.created && res.message.status !== 'skipped') queued += 1;
    }
  }
  return queued;
}

// ---- the hourly run ----

// Job handler: everything one connection should send now. `anyHour` (the
// "Run now" button) skips the wait for the send hour.
async function run(connectionId, now = clock.now(), { anyHour = false } = {}) {
  const conn = await IntegrationConnection.findOne({ _id: connectionId, provider: 'whatsapp' });
  if (!conn || !conn.enabled || conn.status !== 'connected') return { skipped: 'connection not connected' };
  const settings = settingsOf(conn, whatsappDef());
  const out = { dispatch: 0, reminders: 0, lowStock: 0 };
  if (settings.dispatchEnabled) out.dispatch = await catchUpDispatches(conn, settings, now);
  if (anyHour || istHour(now) >= Number(settings.sendHour ?? 10)) {
    const today = istDate(now);
    if (settings.reminderEnabled) out.reminders = await paymentReminders(conn, settings, today);
    if (settings.lowStockEnabled) out.lowStock = await lowStockAlert(conn, settings, today);
  }
  const total = out.dispatch + out.reminders + out.lowStock;
  if (total) {
    const parts = [out.reminders && `${out.reminders} payment reminder(s)`, out.lowStock && `${out.lowStock} stock alert(s)`, out.dispatch && `${out.dispatch} missed dispatch notice(s)`].filter(Boolean);
    await connections.log(conn, { action: 'automations', message: `Queued ${parts.join(', ')}`, count: total, details: out });
  }
  return out;
}

// Queues each connected WhatsApp connection's run for the top of the next
// hour; the dedupe key keeps it to one waiting run per connection, so this
// may be called as often as the scheduler likes.
async function scheduleDue(now = clock.now()) {
  const conns = await runAsSystem(() => IntegrationConnection.find({ provider: 'whatsapp', enabled: true, status: 'connected' }).select('tenant').lean());
  const runAt = new Date(Math.floor(now.getTime() / 3600000) * 3600000 + 3600000);
  let queued = 0;
  // One connection failing to queue must not stop the rest (each enqueue is
  // atomic and deduplicated, so the next tick simply tries it again).
  for (const c of conns) {
    try {
      await queue.enqueue(RUN_JOB, { connectionId: String(c._id) }, { tenant: c.tenant, runAt, dedupeKey: `${RUN_JOB}:${c._id}` });
      queued += 1;
    } catch (err) {
      logger.error(`[whatsapp] could not schedule automations for connection ${c._id}: ${err.message}`);
    }
  }
  return queued;
}

let subscribed = false;
function registerJobs() {
  queue.register(messages.SEND_JOB, async (payload, job) => messages.sendQueued(payload.messageId, job), { maxAttempts: messages.SEND_ATTEMPTS });
  queue.register(RUN_JOB, async (payload) => run(payload.connectionId), { maxAttempts: 3 });
  if (!subscribed) {
    events.subscribe('sales.dispatched', (payload) => onDispatched(payload).catch((err) => logger.error(`[whatsapp] dispatch notice failed: ${err.message}`)));
    subscribed = true;
  }
}

module.exports = {
  RUN_JOB, registerJobs, scheduleDue, run, onDispatched, notifyDispatch, paymentReminders, lowStockAlert, lowStockText, istDate, istHour, oneLine,
};
