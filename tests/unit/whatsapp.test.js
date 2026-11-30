// Stage 8: the WhatsApp pieces that need no database - numbers and consent,
// the Cloud API request and webhook shapes, error mapping, the simulator's
// rules, settings checks and the text of the stock alert.

const crypto = require('crypto');
const registry = require('../../backend/src/integrations');
const { cleanSettings } = require('../../backend/src/integrations/integrationService');
const { normalizeNumber, displayNumber, whatsappUpdate } = require('../../backend/src/integrations/whatsapp/contacts');
const client = require('../../backend/src/integrations/whatsapp/client');
const simulator = require('../../backend/src/integrations/whatsapp/simulator');
const automations = require('../../backend/src/integrations/whatsapp/automations');
const { IntegrationError } = require('../../backend/src/integrations/core/errors');

const code = (fn) => {
  try {
    fn();
  } catch (err) {
    return err.code;
  }
  return null;
};

describe('WhatsApp numbers', () => {
  test.each([
    ['98765 43210', '919876543210'],
    ['+91 98765-43210', '919876543210'],
    ['09876543210', '919876543210'],
    ['0091 9876543210', '919876543210'],
    ['(+91) 98765 43210', '919876543210'],
    ['+971 50 123 4567', '971501234567'],
    ['+1 (415) 555-0100', '14155550100'],
  ])('%s -> %s', (input, digits) => expect(normalizeNumber(input)).toBe(digits));

  test.each(['12345', 'abc', '5876543210', '044 2345 6789', '+0 12345678', '', null, '+1234567890123456'])('%s is refused', (input) => {
    expect(normalizeNumber(input)).toBeNull();
  });

  test('shown the way people write them', () => {
    expect(displayNumber('919876543210')).toBe('+91 98765 43210');
    expect(displayNumber('971501234567')).toBe('+971501234567');
    expect(displayNumber('')).toBe('');
  });
});

describe('WhatsApp consent', () => {
  const user = { _id: 'user-1' };

  test('untouched when no WhatsApp field is sent', () => {
    expect(whatsappUpdate({ name: 'x' }, {}, user)).toBeUndefined();
  });

  test('an opt-in records who, how and when, and needs a number', () => {
    const w = whatsappUpdate({ whatsappNumber: '98765 43210', whatsappOptIn: true, whatsappOptInSource: 'written' }, {}, user);
    expect(w).toMatchObject({ number: '919876543210', optIn: true, optInBy: 'user-1', optInSource: 'written' });
    expect(w.optInAt).toBeInstanceOf(Date);
    expect(code(() => whatsappUpdate({ whatsappOptIn: true }, {}, user))).toBe('WHATSAPP_NUMBER_REQUIRED');
    expect(code(() => whatsappUpdate({ whatsappNumber: '12345' }, {}, user))).toBe('INVALID_WHATSAPP_NUMBER');
  });

  test('a new number clears the consent unless an opt-in for it is sent too', () => {
    const before = { number: '919876543210', optIn: true, optInAt: new Date('2026-01-01'), optInSource: 'verbal' };
    expect(whatsappUpdate({ whatsappNumber: '+91 99999 11111' }, before, user)).toMatchObject({ number: '919999911111', optIn: false });
    const again = whatsappUpdate({ whatsappNumber: '+91 99999 11111', whatsappOptIn: true, whatsappOptInSource: 'website' }, before, user);
    expect(again).toMatchObject({ optIn: true, optInSource: 'website' });
    expect(again.optInAt.getTime()).toBeGreaterThan(before.optInAt.getTime());
    // The same number written differently is not a change.
    expect(whatsappUpdate({ whatsappNumber: '09876543210' }, before, user)).toMatchObject({ optIn: true });
  });

  test('opting out and removing the number', () => {
    const before = { number: '919876543210', optIn: true };
    const out = whatsappUpdate({ whatsappOptIn: false }, before, user);
    expect(out).toMatchObject({ optIn: false });
    expect(out.optedOutAt).toBeInstanceOf(Date);
    expect(whatsappUpdate({ whatsappNumber: null }, before, user)).toMatchObject({ number: undefined, optIn: false });
  });
});

describe('WhatsApp Cloud API shapes', () => {
  test('a template message', () => {
    expect(client.templateMessage({ to: '919876543210', template: 'stockflow_order_dispatched', language: 'en', variables: ['Sharma Traders', 'SO-1', 'Acme'] })).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '919876543210',
      type: 'template',
      template: {
        name: 'stockflow_order_dispatched',
        language: { code: 'en' },
        components: [{ type: 'body', parameters: [{ type: 'text', text: 'Sharma Traders' }, { type: 'text', text: 'SO-1' }, { type: 'text', text: 'Acme' }] }],
      },
    });
    expect(client.templateMessage({ to: '1', template: 'hello_world', language: 'en_US' }).template).toEqual({ name: 'hello_world', language: { code: 'en_US' } });
  });

  test('templates read from Meta keep the body and count their values', () => {
    expect(client.templateFromGraph({
      name: 'stockflow_payment_reminder', language: 'en', status: 'APPROVED', category: 'UTILITY',
      components: [{ type: 'HEADER', text: 'Reminder' }, { type: 'BODY', text: 'Hi {{1}}, invoice {{2}} for Rs. {{3}} from {{4}} was due on {{5}}.' }],
    })).toEqual({ name: 'stockflow_payment_reminder', language: 'en', status: 'APPROVED', category: 'UTILITY', body: 'Hi {{1}}, invoice {{2}} for Rs. {{3}} from {{4}} was due on {{5}}.', variableCount: 5 });
  });

  test('webhooks: statuses, failures and STOP replies', () => {
    const parsed = client.parseNotification({
      object: 'whatsapp_business_account',
      entry: [{
        changes: [
          { field: 'messages', value: { statuses: [{ id: 'wamid.A', status: 'delivered', timestamp: '1762900000', recipient_id: '919876543210' }, { id: 'wamid.B', status: 'failed', timestamp: '1762900001', errors: [{ code: 131026, title: 'Message undeliverable' }] }] } },
          { field: 'messages', value: { messages: [{ from: '919876543210', id: 'wamid.IN1', timestamp: '1762900002', type: 'text', text: { body: '  Stop ' } }, { from: '919876543210', id: 'wamid.IN2', type: 'text', text: { body: 'When will it arrive?' } }] } },
          { field: 'account_update', value: {} },
        ],
      }],
    });
    expect(parsed.statuses).toEqual([
      { id: 'wamid.A', status: 'delivered', at: new Date(1762900000 * 1000).toISOString(), recipient: '919876543210', error: null },
      { id: 'wamid.B', status: 'failed', at: new Date(1762900001 * 1000).toISOString(), recipient: undefined, error: { code: '131026', message: 'Message undeliverable' } },
    ]);
    expect(parsed.inbound.map((m) => [m.id, m.optOut])).toEqual([['wamid.IN1', true], ['wamid.IN2', false]]);
  });

  test('Meta error codes become retry / stop decisions', () => {
    const graph = (c, status = 400) => client.graphError(new IntegrationError('x', { status, details: { error: { code: c, message: 'm' } } }));
    expect(graph(190, 401)).toMatchObject({ code: 'PROVIDER_AUTH', auth: true, retryable: false });
    expect(graph(130429)).toMatchObject({ code: 'PROVIDER_RATE_LIMIT', retryable: true, retryAfterMs: 60000 });
    expect(graph(131026)).toMatchObject({ code: 'PROVIDER_REJECTED', retryable: false, permanent: true });
    const plain = new IntegrationError('timeout', { code: 'PROVIDER_TIMEOUT', retryable: true });
    expect(client.graphError(plain)).toBe(plain);
  });
});

describe('WhatsApp live client', () => {
  const calls = [];
  const http = async (req) => {
    calls.push(req);
    if (req.url.endsWith('/messages')) return { status: 200, body: { messages: [{ id: 'wamid.LIVE1', message_status: 'accepted' }] } };
    if (req.url.includes('/message_templates')) {
      return req.query.after
        ? { status: 200, body: { data: [{ name: 'b', language: 'en', status: 'PENDING', components: [] }], paging: {} } }
        : { status: 200, body: { data: [{ name: 'a', language: 'en', status: 'APPROVED', components: [{ type: 'BODY', text: '{{1}}' }] }], paging: { next: 'x', cursors: { after: 'CUR' } } } };
    }
    return { status: 200, body: { display_phone_number: '+91 80000 00000', verified_name: 'Acme', quality_rating: 'GREEN' } };
  };
  const live = client.createLiveClient({
    connectionId: 'c1', account: '1234567890', credentials: { accessToken: 'EAAG-token', appSecret: 'app-secret', businessAccountId: '999' }, settings: {}, http,
  });

  beforeEach(() => calls.splice(0));

  test('sends to the pinned Graph API version with the bearer token', async () => {
    const res = await live.sendTemplate({ to: '919876543210', template: 't', language: 'en', variables: ['x'] });
    expect(res).toEqual({ id: 'wamid.LIVE1', status: 'accepted' });
    expect(calls[0]).toMatchObject({ method: 'POST', url: `https://graph.facebook.com/${client.GRAPH_VERSION}/1234567890/messages`, headers: { authorization: 'Bearer EAAG-token' } });
    expect(calls[0].json.to).toBe('919876543210');
  });

  test('connection test and templates (all pages)', async () => {
    expect((await live.testConnection()).account).toBe('+91 80000 00000');
    const list = await live.fetchTemplates();
    expect(list.map((t) => [t.name, t.status, t.variableCount])).toEqual([['a', 'APPROVED', 1], ['b', 'PENDING', 0]]);
    expect(calls.filter((c) => c.url.includes('/999/message_templates'))).toHaveLength(2);
  });

  test('webhook signature over the raw bytes with the app secret', () => {
    const raw = Buffer.from('{"object":"whatsapp_business_account"}');
    const good = `sha256=${crypto.createHmac('sha256', 'app-secret').update(raw).digest('hex')}`;
    expect(live.verifyWebhook({ headers: { 'x-hub-signature-256': good }, rawBody: raw })).toBe(true);
    expect(live.verifyWebhook({ headers: { 'x-hub-signature-256': good }, rawBody: Buffer.from(`${raw} `) })).toBe(false);
    expect(live.verifyWebhook({ headers: {}, rawBody: raw })).toBe(false);
  });

  test('verification handshake answers only the right token', () => {
    const token = client.verifyTokenFor('c1');
    expect(token).toHaveLength(32);
    expect(token).not.toBe(client.verifyTokenFor('c2'));
    expect(live.answerChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': '12345' })).toBe('12345');
    expect(live.answerChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '12345' })).toBeNull();
    expect(live.answerChallenge({ 'hub.mode': 'unsubscribe', 'hub.verify_token': token })).toBeNull();
  });

  test('other Meta notifications are acknowledged but ignored', () => {
    expect(live.parseWebhook({ body: { object: 'page' } })).toMatchObject({ ignore: true });
    expect(live.parseWebhook({ body: { object: 'whatsapp_business_account', entry: [] } })).toMatchObject({ ignore: true });
  });
});

describe('WhatsApp simulator', () => {
  const sim = simulator.createSimulatedClient({ connectionId: 'c1' });
  const send = (over) => sim.sendTemplate({ to: '919876543210', template: 'stockflow_order_dispatched', language: 'en', variables: ['a', 'b', 'c'], ...over });

  test('follows the real API\'s rules', async () => {
    expect((await send()).id).toMatch(/^wamid\.SIM/);
    await expect(send({ template: 'nope' })).rejects.toThrow('132001');
    await expect(send({ template: 'stockflow_seasonal_offer', variables: ['a'] })).rejects.toThrow('not approved');
    await expect(send({ variables: ['a'] })).rejects.toThrow('1 given, 3 expected');
    await expect(send({ to: '12' })).rejects.toThrow('131009');
  });

  test('its webhooks are signed and parse like Meta\'s', () => {
    const req = simulator.webhookFor('c1', 'read', { waMessageId: 'wamid.X', to: '919876543210' });
    expect(sim.verifyWebhook(req)).toBe(true);
    const parsed = sim.parseWebhook({ body: JSON.parse(req.rawBody) });
    expect(parsed).toMatchObject({ topic: 'message status', eventId: 'wamid.X:read' });
    const stop = sim.parseWebhook({ body: JSON.parse(simulator.webhookFor('c1', 'reply_stop', { to: '919876543210' }).rawBody) });
    expect(stop.whatsapp.inbound[0]).toMatchObject({ from: '919876543210', optOut: true });
  });
});

describe('WhatsApp settings', () => {
  const def = registry.get('whatsapp');

  test('reminder days are tidied and checked', () => {
    expect(cleanSettings(def, { reminderDays: '7, -3,0, 7' })).toEqual({ reminderDays: '-3, 0, 7' });
    expect(code(() => cleanSettings(def, { reminderDays: 'soon' }))).toBe('VALIDATION_ERROR');
    expect(code(() => cleanSettings(def, { reminderDays: '200' }))).toBe('VALIDATION_ERROR');
  });

  test('team numbers become WhatsApp numbers, at most five', () => {
    expect(cleanSettings(def, { teamNumbers: '98765 43210, +971 50 123 4567' })).toEqual({ teamNumbers: '919876543210, 971501234567' });
    expect(cleanSettings(def, { teamNumbers: '' })).toEqual({ teamNumbers: null });
    expect(code(() => cleanSettings(def, { teamNumbers: '12345' }))).toBe('VALIDATION_ERROR');
    expect(code(() => cleanSettings(def, { teamNumbers: Array(6).fill(0).map((_, i) => `98765 4321${i}`).join(',') }))).toBe('VALIDATION_ERROR');
  });

  test('nobody is messaged at night', () => {
    expect(code(() => cleanSettings(def, { sendHour: 23 }))).toBe('VALIDATION_ERROR');
    expect(cleanSettings(def, { sendHour: '9' })).toEqual({ sendHour: 9 });
  });
});

describe('WhatsApp automations text', () => {
  test('template values are one line', () => {
    expect(automations.oneLine('Line one\nline\ttwo      end')).toBe('Line one line two   end');
  });

  test('stock alert lists the first five items and counts the rest', () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({ product: { code: `P-${i + 1}`, name: `Item ${i + 1}`, uom: 'pcs' }, available: i + 0.5 }));
    expect(automations.lowStockText(rows)).toBe('P-1 Item 1 (0.5 pcs left), P-2 Item 2 (1.5 pcs left), P-3 Item 3 (2.5 pcs left), P-4 Item 4 (3.5 pcs left), P-5 Item 5 (4.5 pcs left), and 2 more.');
  });

  test('days and hours are India time', () => {
    const lateUtc = new Date('2026-11-12T20:00:00Z'); // 01:30 on the 13th in India
    expect(automations.istDate(lateUtc)).toBe('2026-11-13');
    expect(automations.istHour(lateUtc)).toBe(1);
  });
});
