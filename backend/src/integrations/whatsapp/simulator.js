// Simulated mode for WhatsApp: a pretend WhatsApp Business number, so the
// whole flow - templates, automations, sending, delivery and read receipts,
// failures and "STOP" replies - can be tried before a Meta account exists.
//
// Sending follows the real API's rules (approved template, right number of
// values, a valid number) and answers with a message id. What happens to a
// message afterwards is made to happen from the screen (Deliver, Read,
// Fail, Reply STOP) and reaches StockFlow exactly like Meta's: a signed
// webhook through the public receiver and the job queue.

const crypto = require('crypto');
const { IntegrationError } = require('../core/errors');
const { safeEqual, deriveSecret } = require('../../security/crypto');
const { sign, parseNotification, verifyTokenFor } = require('./client');

const SIM_NUMBER = '+91 80000 12345';
const SIM_PHONE_ID = '100000000000001';

// What a typical StockFlow customer would have had approved.
const TEMPLATES = [
  { name: 'stockflow_order_dispatched', language: 'en', category: 'UTILITY', status: 'APPROVED', body: 'Hello {{1}}, your order {{2}} from {{3}} has been dispatched today. Thank you for your business.' },
  { name: 'stockflow_payment_reminder', language: 'en', category: 'UTILITY', status: 'APPROVED', body: 'Hello {{1}}, this is a reminder about invoice {{2}} for Rs. {{3}} from {{4}}, due on {{5}}. If it has already been paid, please ignore this message.' },
  { name: 'stockflow_low_stock', language: 'en', category: 'UTILITY', status: 'APPROVED', body: 'Stock alert for {{1}}: {{2}} items are at or below their reorder level. {{3}}' },
  { name: 'stockflow_seasonal_offer', language: 'en', category: 'MARKETING', status: 'PENDING', body: 'Hello {{1}}, our festive offer is here!' },
].map((t) => ({ ...t, variableCount: Math.max(0, ...[...t.body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]))) }));

const EVENTS = ['deliver', 'read', 'fail', 'reply_stop'];

const secretFor = (connectionId) => deriveSecret(`whatsapp-sim:${connectionId}`);

function createSimulatedClient(ctx) {
  const secret = secretFor(ctx.connectionId);
  return {
    async testConnection() {
      return { account: SIM_NUMBER, message: `Simulated WhatsApp number ${SIM_NUMBER} is ready (no messages leave StockFlow)` };
    },
    async fetchTemplates() {
      return TEMPLATES.map((t) => ({ ...t }));
    },
    async sendTemplate({ to, template, language, variables = [] }) {
      const t = TEMPLATES.find((x) => x.name === template && x.language === language);
      if (!t) throw new IntegrationError(`WhatsApp error 132001: Template name does not exist in the translation (${template} / ${language})`, { code: 'PROVIDER_REJECTED' });
      if (t.status !== 'APPROVED') throw new IntegrationError(`WhatsApp error 132015: Template is not approved (${t.status.toLowerCase()})`, { code: 'PROVIDER_REJECTED' });
      if (variables.length !== t.variableCount) throw new IntegrationError(`WhatsApp error 132000: Number of parameters does not match the expected number of params (${variables.length} given, ${t.variableCount} expected)`, { code: 'PROVIDER_REJECTED' });
      if (!/^\d{8,15}$/.test(String(to))) throw new IntegrationError('WhatsApp error 131009: Parameter value is not valid (recipient number)', { code: 'PROVIDER_REJECTED' });
      return { id: `wamid.SIM${crypto.randomBytes(12).toString('hex').toUpperCase()}`, status: 'accepted' };
    },
    verifyWebhook({ headers, rawBody }) {
      const got = headers['x-hub-signature-256'];
      return Boolean(got) && safeEqual(String(got), sign(rawBody, secret));
    },
    parseWebhook({ body }) {
      const parsed = parseNotification(body);
      if (!parsed.statuses.length && !parsed.inbound.length) return { topic: 'messages', ignore: true, ignoreReason: 'no message statuses or replies in it' };
      const first = parsed.statuses[0] ? `${parsed.statuses[0].id}:${parsed.statuses[0].status}` : `in:${parsed.inbound[0].id}`;
      return { topic: parsed.statuses.length ? 'message status' : 'reply', eventId: first, whatsapp: parsed };
    },
    answerChallenge(query) {
      if (query['hub.mode'] !== 'subscribe') return null;
      return safeEqual(String(query['hub.verify_token'] || ''), verifyTokenFor(ctx.connectionId)) ? String(query['hub.challenge'] || '') : null;
    },
  };
}

// The webhook Meta would send for `event` on `message` (a WhatsAppMessage).
function webhookFor(connectionId, event, message, now = new Date()) {
  const ts = String(Math.floor(now.getTime() / 1000));
  const value = { messaging_product: 'whatsapp', metadata: { display_phone_number: SIM_NUMBER.replace(/\D/g, ''), phone_number_id: SIM_PHONE_ID } };
  if (event === 'reply_stop') {
    value.contacts = [{ wa_id: message.to, profile: { name: message.contact?.name || '' } }];
    value.messages = [{ from: message.to, id: `wamid.SIMIN${crypto.randomBytes(8).toString('hex').toUpperCase()}`, timestamp: ts, type: 'text', text: { body: 'STOP' } }];
  } else {
    const status = { deliver: 'delivered', read: 'read', fail: 'failed' }[event];
    value.statuses = [{
      id: message.waMessageId,
      status,
      timestamp: ts,
      recipient_id: message.to,
      ...(status === 'failed' && { errors: [{ code: 131026, title: 'Message undeliverable', message: 'Message undeliverable' }] }),
    }];
  }
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'SIMWABA', changes: [{ field: 'messages', value }] }] });
  return { rawBody: Buffer.from(body), headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(Buffer.from(body), secretFor(connectionId)) } };
}

module.exports = { createSimulatedClient, webhookFor, TEMPLATES, EVENTS, SIM_NUMBER, secretFor };
