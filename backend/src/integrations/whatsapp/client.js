// WhatsApp Cloud API (Meta) - the calls StockFlow makes, and the webhooks
// Meta sends back.
//
//   GET  /{phone-number-id}?fields=display_phone_number,verified_name,quality_rating
//        - connection test; the display number becomes the account name
//   GET  /{whatsapp-business-account-id}/message_templates
//        - the approved templates (paged with paging.cursors.after)
//   POST /{phone-number-id}/messages
//        - send one template message; answers { messages: [{ id: "wamid..." }] }
//
// Webhooks: Meta POSTs to the connection's address with the header
// X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the raw body with the app
// secret>. The body is { object: "whatsapp_business_account", entry: [{
// changes: [{ field: "messages", value: { metadata, statuses: [...],
// messages: [...] } }] }] }. Statuses say sent / delivered / read / failed
// for messages we sent; messages are what people wrote back. StockFlow only
// looks for STOP-style opt-outs in them (the body itself stays in the
// webhook inbox for its usual 30 days, like every webhook). Registering the address is a GET handshake with
// hub.mode=subscribe, hub.verify_token and hub.challenge.
//
// Graph API version: one constant, so moving to a newer version is a
// one-line change (v26.0 was the newest when this was written, Nov 2026).

const crypto = require('crypto');
const { IntegrationError } = require('../core/errors');
const { safeEqual, deriveSecret } = require('../../security/crypto');

const GRAPH_VERSION = 'v26.0';
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
const MAX_TEMPLATE_PAGES = 10;

// Words that mean "stop messaging me" in the replies people actually send.
const STOP_WORDS = ['stop', 'unsubscribe', 'stop all', 'opt out', 'optout', 'cancel', 'band karo', 'बंद'];

// The token Meta must echo when the webhook address is registered. Derived
// from the server key, so nothing extra is stored and each connection has
// its own.
const verifyTokenFor = (connectionId) => deriveSecret(`whatsapp-verify:${connectionId}`).slice(0, 32);

const sign = (rawBody, secret) => `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;

// Meta's error code 190 is an expired or revoked token; 4, 80007 and
// 130429 are rate limits; 131xxx are per-message problems (bad number,
// template missing, not a WhatsApp user...) that a retry will not fix.
function graphError(err) {
  const g = err.details?.error || {};
  const code = Number(g.code);
  if (code === 190 || code === 10 || code === 200) {
    return new IntegrationError(`WhatsApp refused the access token: ${g.message || err.message}`, { code: 'PROVIDER_AUTH', auth: true, status: err.providerStatus });
  }
  if ([4, 80007, 130429, 131048, 131056].includes(code)) {
    return new IntegrationError(`WhatsApp asked us to slow down: ${g.message || err.message}`, { code: 'PROVIDER_RATE_LIMIT', retryable: true, status: 429, retryAfterMs: 60 * 1000 });
  }
  if (code) {
    const detail = g.error_data?.details ? ` (${g.error_data.details})` : '';
    return new IntegrationError(`WhatsApp error ${code}: ${g.message || err.message}${detail}`, { code: 'PROVIDER_REJECTED', retryable: false, status: err.providerStatus, details: { graphCode: code } });
  }
  return err;
}

// Body text and number of {{n}} placeholders of a template.
function templateFromGraph(t) {
  const body = (t.components || []).find((c) => c.type === 'BODY');
  const text = body?.text || '';
  const vars = [...text.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
  return {
    name: t.name,
    language: t.language,
    category: t.category,
    status: t.status,
    body: text.slice(0, 1100),
    variableCount: vars.length ? Math.max(...vars) : 0,
  };
}

// The Cloud API body for one template message.
function templateMessage({ to, template, language, variables = [] }) {
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'template',
    template: {
      name: template,
      language: { code: language },
      ...(variables.length && { components: [{ type: 'body', parameters: variables.map((text) => ({ type: 'text', text: String(text) })) }] }),
    },
  };
}

// The parts of a webhook StockFlow uses. Of what people write back only
// one thing is taken: whether it was an opt-out (STOP).
function parseNotification(body) {
  const statuses = [];
  const inbound = [];
  for (const entry of body?.entry || []) {
    for (const change of entry.changes || []) {
      if (change.field !== 'messages') continue;
      const v = change.value || {};
      for (const s of v.statuses || []) {
        statuses.push({
          id: s.id,
          status: s.status,
          at: s.timestamp ? new Date(Number(s.timestamp) * 1000).toISOString() : null,
          recipient: s.recipient_id,
          error: s.errors?.[0] ? { code: String(s.errors[0].code), message: String(s.errors[0].message || s.errors[0].title || '').slice(0, 300) } : null,
        });
      }
      for (const m of v.messages || []) {
        const text = m.type === 'text' ? m.text?.body : m.type === 'button' ? m.button?.text : m.interactive?.button_reply?.title;
        const word = String(text || '').trim().toLowerCase();
        inbound.push({ id: m.id, from: m.from, at: m.timestamp ? new Date(Number(m.timestamp) * 1000).toISOString() : null, optOut: STOP_WORDS.includes(word) });
      }
    }
  }
  return { statuses, inbound };
}

function createLiveClient(ctx) {
  const { accessToken, appSecret } = ctx.credentials;
  const phoneNumberId = String(ctx.account || '').trim();
  const businessAccountId = String(ctx.credentials.businessAccountId || '').trim();

  async function call(method, path, { query, json } = {}) {
    try {
      const res = await ctx.http({ method, url: `${GRAPH}${path}`, query, json, headers: { authorization: `Bearer ${accessToken}` }, label: 'WhatsApp' });
      return res.body;
    } catch (err) {
      throw graphError(err);
    }
  }

  return {
    async testConnection() {
      const p = await call('GET', `/${encodeURIComponent(phoneNumberId)}`, { query: { fields: 'display_phone_number,verified_name,quality_rating' } });
      return {
        account: p.display_phone_number,
        message: `WhatsApp answered for ${p.verified_name || 'the business'} on ${p.display_phone_number} (quality ${p.quality_rating || 'unknown'})`,
        details: { verifiedName: p.verified_name, qualityRating: p.quality_rating },
      };
    },

    async fetchTemplates() {
      const out = [];
      let after;
      for (let page = 0; page < MAX_TEMPLATE_PAGES; page += 1) {
        const body = await call('GET', `/${encodeURIComponent(businessAccountId)}/message_templates`, { query: { fields: 'name,language,status,category,components', limit: 100, ...(after && { after }) } });
        out.push(...(body.data || []).map(templateFromGraph));
        after = body.paging?.next ? body.paging?.cursors?.after : null;
        if (!after) break;
      }
      return out;
    },

    async sendTemplate(message) {
      const body = await call('POST', `/${encodeURIComponent(phoneNumberId)}/messages`, { json: templateMessage(message) });
      const id = body.messages?.[0]?.id;
      if (!id) throw new IntegrationError('WhatsApp accepted the message but returned no message id', { code: 'PROVIDER_ERROR' });
      return { id, status: body.messages[0].message_status || 'accepted' };
    },

    verifyWebhook({ headers, rawBody }) {
      const got = headers['x-hub-signature-256'];
      return Boolean(appSecret && got) && safeEqual(String(got), sign(rawBody, appSecret));
    },

    parseWebhook({ body }) {
      if (body?.object !== 'whatsapp_business_account') return { topic: String(body?.object || 'unknown'), ignore: true, ignoreReason: 'not a WhatsApp Business notification' };
      const parsed = parseNotification(body);
      if (!parsed.statuses.length && !parsed.inbound.length) return { topic: 'messages', ignore: true, ignoreReason: 'no message statuses or replies in it' };
      // Meta has no delivery id; a status is unique by message id + status.
      const first = parsed.statuses[0] ? `${parsed.statuses[0].id}:${parsed.statuses[0].status}` : `in:${parsed.inbound[0].id}`;
      return { topic: parsed.statuses.length ? 'message status' : 'reply', eventId: parsed.statuses.length + parsed.inbound.length === 1 ? first : undefined, whatsapp: parsed };
    },

    answerChallenge(query) {
      if (query['hub.mode'] !== 'subscribe') return null;
      return safeEqual(String(query['hub.verify_token'] || ''), verifyTokenFor(ctx.connectionId)) ? String(query['hub.challenge'] || '') : null;
    },
  };
}

module.exports = { createLiveClient, GRAPH, GRAPH_VERSION, verifyTokenFor, sign, parseNotification, templateFromGraph, templateMessage, graphError, STOP_WORDS };
