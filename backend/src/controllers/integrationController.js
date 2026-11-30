// HTTP layer for the Integration Control Centre and provider webhooks.
// Business rules live in integrations/integrationService.js and
// integrations/core/webhooks.js.

const service = require('../integrations/integrationService');
const shopifyCompliance = require('../integrations/shopify/compliance');
const webhooks = require('../integrations/core/webhooks');
const whatsapp = require('../integrations/whatsapp/whatsappService');
const { currentTenant } = require('../security/tenantContext');

const ok = (res, data, status = 200) => res.status(status).json({ data });
const id = (req) => req.valid.params.id;

module.exports = {
  providers: async (_req, res) => ok(res, service.providers()),
  overview: async (_req, res) => ok(res, await service.overview()),
  get: async (req, res) => ok(res, await service.get(id(req))),
  create: async (req, res) => ok(res, await service.create(req.valid.body, req.user), 201),
  update: async (req, res) => ok(res, await service.update(id(req), req.valid.body, req.user)),
  remove: async (req, res) => ok(res, await service.remove(id(req), req.user)),
  credentials: async (req, res) => ok(res, await service.setCredentials(id(req), req.valid.body.values, req.user)),
  run: async (req, res) => ok(res, await service.runNow(id(req), req.valid.body, req.user)),
  rotateWebhook: async (req, res) => ok(res, await service.rotateWebhook(id(req), req.user)),
  history: async (req, res) => res.json(await service.history(id(req), req.valid.query)),
  items: async (req, res) => res.json(await service.itemMap(id(req), req.valid.query, req.user)),
  externalItems: async (req, res) => ok(res, await service.externalItems(id(req), req.valid.query)),
  setLink: async (req, res) => ok(res, await service.setLink(id(req), req.valid.body, req.user)),
  autoMatch: async (req, res) => ok(res, await service.autoMatch(id(req), req.user)),
  webhooks: async (req, res) => res.json(await service.listWebhooks(id(req), req.valid.query)),
  retryWebhook: async (req, res) => ok(res, await service.retryWebhook(id(req), req.valid.params.inboxId, req.user)),
  jobs: async (req, res) => ok(res, await service.jobs(id(req), currentTenant())),
  simulator: async (req, res) => ok(res, await service.simulatorView(id(req))),
  simulate: async (req, res) => ok(res, await service.simulate(id(req), req.valid.body.event, req.user)),
  // ---- WhatsApp ----
  waTemplates: async (req, res) => ok(res, await whatsapp.templates(id(req))),
  waSyncTemplates: async (req, res) => ok(res, await whatsapp.syncTemplates(id(req), req.user)),
  waMessages: async (req, res) => res.json(await whatsapp.messageLog(id(req), req.valid.query)),
  waSend: async (req, res) => ok(res, await whatsapp.send(id(req), req.valid.body, req.user), 201),
  waRun: async (req, res) => ok(res, await whatsapp.runNow(id(req), req.user)),
  waRetry: async (req, res) => ok(res, await whatsapp.retry(id(req), req.valid.params.messageId, req.user)),
  waSimulate: async (req, res) => ok(res, await whatsapp.simulate(id(req), req.valid.params.messageId, req.valid.body.event, req.user)),
  // ---- public webhook receiver (no login; the provider's signature is the proof) ----
  receiveWebhook: async (req, res) => {
    const out = await webhooks.receive({ provider: req.params.provider, key: req.params.key, headers: req.headers, rawBody: req.body });
    res.status(200).json(out);
  },
  shopifyCompliance: async (req, res) => {
    const out = await shopifyCompliance.receive({ headers: req.headers, rawBody: req.body });
    res.status(out.status).json(out.body);
  },
  webhookChallenge: async (req, res) => {
    const text = await webhooks.challenge({ provider: req.params.provider, key: req.params.key, query: req.query });
    res.status(200).type('text/plain').send(text);
  },
};
