// WhatsApp Business (Meta's WhatsApp Cloud API): StockFlow sends approved
// template messages when something happens - an order is dispatched, an
// invoice is due or overdue, stock runs low - and follows each message's
// delivery and read receipts.
//
// Modes:
//   simulated - a pretend business number (simulator.js); nothing leaves
//               StockFlow, receipts and STOP replies come from the screen
//   sandbox   - Meta's free test number from the developer dashboard; real
//               messages, to up to five recipient numbers you verify there
//   live      - the business's own WhatsApp number
// See docs/integrations/whatsapp.md for set-up and the template texts.

const registry = require('../core/registry');
const { normalizeNumber } = require('./contacts');
const { createLiveClient, verifyTokenFor, GRAPH_VERSION } = require('./client');
const { createSimulatedClient } = require('./simulator');
const messages = require('./messages');
const automations = require('./automations');

// "-3, 0, 7" -> [-3, 0, 7]: days before (negative) or after the due date.
function cleanReminderDays(value) {
  if (value === null) return null;
  const days = String(value).split(/[\s,]+/).filter(Boolean).map(Number);
  if (!days.length || days.some((d) => !Number.isInteger(d) || d < -30 || d > 90)) {
    throw new Error('Reminder days must be whole numbers from -30 to 90, separated by commas (e.g. -3, 0, 7)');
  }
  return [...new Set(days)].sort((a, b) => a - b).slice(0, 6).join(', ');
}

// Team numbers for the stock alert: up to 5, stored as digits.
function cleanTeamNumbers(value) {
  if (value === null) return null;
  const parts = String(value).split(/[,;\n]+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length > 5) throw new Error('Up to 5 team numbers can get the stock alert');
  const out = parts.map((p) => {
    const n = normalizeNumber(p);
    if (!n) throw new Error(`"${p}" is not a WhatsApp number - use the full number with country code, e.g. +91 98765 43210`);
    return n;
  });
  return [...new Set(out)].join(', ');
}

const def = registry.register({
  id: 'whatsapp',
  label: 'WhatsApp Business',
  category: 'messaging',
  kind: 'api',
  description: 'Sends your approved WhatsApp templates when orders are dispatched, invoices fall due and stock runs low, and tracks delivery and read receipts.',
  modes: ['simulated', 'sandbox', 'live'],
  capabilities: ['messages', 'webhooks'],
  schedule: {},
  module: 'whatsapp',
  accountLabel: 'Phone number ID',
  credentialFields: [
    { key: 'businessAccountId', label: 'WhatsApp Business Account ID', secret: false, requiredIn: ['sandbox', 'live'], help: 'Meta developer dashboard > your app > WhatsApp > API Setup, under the test or business number. Used to read your message templates.' },
    { key: 'accessToken', label: 'Access token', requiredIn: ['sandbox', 'live'], help: 'A permanent token of a system user (Business Settings > System users) with whatsapp_business_messaging and whatsapp_business_management. The 24-hour token from API Setup works for a quick sandbox try.' },
    { key: 'appSecret', label: 'App secret', requiredIn: ['sandbox', 'live'], help: 'App settings > Basic > App secret. Meta signs every webhook with it; unsigned or wrongly signed webhooks are refused.' },
  ],
  settingsFields: [
    { key: 'language', label: 'Template language code', type: 'text', help: 'The language your templates were approved in, e.g. en, en_US or hi. Each template name below must exist in this language.' },
    { key: 'dispatchEnabled', label: 'Dispatch notice', type: 'boolean', help: 'Message the customer when their sales order is dispatched.' },
    { key: 'dispatchTemplate', label: 'Dispatch template', type: 'text', help: 'Values: {{1}} customer name, {{2}} order number, {{3}} your company name.' },
    { key: 'reminderEnabled', label: 'Payment reminders', type: 'boolean', help: 'Remind customers about unpaid invoices on the days below.' },
    { key: 'reminderTemplate', label: 'Reminder template', type: 'text', help: 'Values: {{1}} customer name, {{2}} invoice number, {{3}} amount, {{4}} your company name, {{5}} due date.' },
    { key: 'reminderDays', label: 'Reminder days', type: 'text', clean: cleanReminderDays, help: 'Days relative to the due date: -3 is three days before, 0 the due date, 7 a week late. Up to 6.' },
    { key: 'lowStockEnabled', label: 'Daily stock alert', type: 'boolean', help: 'Once a day, tell the team numbers below which items are at or below their reorder level.' },
    { key: 'lowStockTemplate', label: 'Stock alert template', type: 'text', help: 'Values: {{1}} business unit, {{2}} number of items, {{3}} the first few items and what is left.' },
    { key: 'teamNumbers', label: 'Team numbers', type: 'text', clean: cleanTeamNumbers, help: 'Who gets the stock alert: up to 5 numbers with country code, separated by commas. Each must have agreed to receive it.' },
    { key: 'sendHour', label: 'Send reminders and alerts at (hour, India time)', type: 'number', min: 7, max: 21, help: 'Daily messages go out at this hour or the first check after it. 7 to 21, so nobody is messaged at night.' },
  ],
  defaultSettings: {
    language: 'en',
    dispatchEnabled: false,
    dispatchTemplate: 'stockflow_order_dispatched',
    reminderEnabled: false,
    reminderTemplate: 'stockflow_payment_reminder',
    reminderDays: '-3, 0, 7',
    lowStockEnabled: false,
    lowStockTemplate: 'stockflow_low_stock',
    teamNumbers: '',
    sendHour: 10,
  },
  liveRequirements: [
    'A Meta Business account (verified for more than the starter sending limit) and an app in the Meta developer dashboard with the WhatsApp product added',
    'A phone number added to the WhatsApp Business Account and registered for the Cloud API - not one that is in use in the WhatsApp or WhatsApp Business phone app',
    'A permanent system-user access token with whatsapp_business_messaging and whatsapp_business_management, the WhatsApp Business Account ID, the phone number ID and the app secret saved here',
    'The dispatch, reminder and stock alert templates created in WhatsApp Manager (Utility category) with the values in the order shown in each setting, and approved by Meta',
    'This connection\'s webhook address and verify token entered under WhatsApp > Configuration, with the "messages" field subscribed, so delivery receipts and STOP replies arrive',
    'A payment method on the WhatsApp Business Account: Meta charges per template message, separately from StockFlow',
    'Every customer or supplier messaged has given consent, recorded on their record (WhatsApp opt-in) - WhatsApp\'s Business Messaging Policy requires it',
    'StockFlow reachable from the internet over HTTPS (APP_URL), so Meta can deliver webhooks',
  ],
  docs: 'docs/integrations/whatsapp.md',
  // Moving to Live never starts messaging real customers by itself.
  offWhenLive: ['dispatchEnabled', 'reminderEnabled', 'lowStockEnabled'],
  // The hourly catch-up of dispatch notices only looks at orders dispatched
  // after the notices were switched on - never at older ones.
  prepareSettings(next, before, now) {
    const out = { ...next };
    if (!out.dispatchEnabled) delete out.dispatchEnabledAt;
    else if (!before.dispatchEnabled || !out.dispatchEnabledAt) out.dispatchEnabledAt = now.toISOString();
    return out;
  },
  // Shown on the connection screen, for the Meta webhook configuration.
  presentExtra: (conn) => ({ verifyToken: verifyTokenFor(conn._id), graphVersion: GRAPH_VERSION }),
  // Templates come with the connection: read them whenever a test passes.
  async afterTest({ conn }) {
    const res = await messages.syncTemplates(conn);
    return { message: `${res.count} templates read, ${res.approved} approved`, details: { templates: res } };
  },
  // Its own background work: sending, and the hourly automations run.
  registerJobs: automations.registerJobs,
  scheduleDue: automations.scheduleDue,
  createClient(ctx) {
    const client = ctx.mode === 'simulated' ? createSimulatedClient(ctx) : createLiveClient(ctx);
    client.handleWebhook = (payload, { connection }) => messages.applyWebhook(connection, payload.whatsapp);
    return client;
  },
});

module.exports = def;
