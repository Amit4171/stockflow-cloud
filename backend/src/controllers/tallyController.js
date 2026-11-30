// HTTP layer for TallyPrime: the settings screens (people) and the Tally
// Bridge API (the bridge program on the customer's PC). Business rules live
// in integrations/tally.

const tally = require('../integrations/tally/tallyService');
const postings = require('../integrations/tally/postingService');
const connections = require('../integrations/core/connections');

const ok = (res, data, status = 200) => res.status(status).json({ data });

module.exports = {
  // ---- screens ----
  list: async (_req, res) => ok(res, await tally.list()),
  get: async (req, res) => ok(res, await tally.get(req.valid.params.id)),
  create: async (req, res) => ok(res, await tally.create(req.valid.body, req.user), 201),
  update: async (req, res) => ok(res, await tally.updateSettings(req.valid.params.id, req.valid.body, req.user)),
  remove: async (req, res) => ok(res, await tally.remove(req.valid.params.id, req.user)),
  newPairing: async (req, res) => ok(res, await tally.newPairing(req.valid.params.id, req.user)),
  revoke: async (req, res) => ok(res, await tally.revokeBridge(req.valid.params.id, req.user)),
  command: async (req, res) => ok(res, await tally.queueCommand(req.valid.params.id, req.valid.body.command, req.user)),
  items: async (req, res) => res.json(await tally.itemMap(req.valid.params.id, req.valid.query, req.user)),
  tallyItems: async (req, res) => ok(res, await tally.tallyItems(req.valid.params.id, req.valid.query)),
  setLink: async (req, res) => ok(res, await tally.setLink(req.valid.params.id, req.valid.body, req.user)),
  autoMatch: async (req, res) => ok(res, await tally.runAutoMatch(req.valid.params.id, req.user)),
  stock: async (req, res) => ok(res, await tally.stockComparison(req.valid.params.id, req.user)),
  stockCount: async (req, res) => ok(res, await tally.createStockCount(req.valid.params.id, req.valid.body, req.user), 201),
  postings: async (req, res) => res.json(await postings.list(req.valid.params.id, req.valid.query)),
  posting: async (req, res) => ok(res, await postings.preview(req.valid.params.id, req.valid.params.postingId)),
  retryPosting: async (req, res) => ok(res, await postings.retry(req.valid.params.id, req.valid.params.postingId, req.user)),
  skipPosting: async (req, res) => ok(res, await postings.skip(req.valid.params.id, req.valid.params.postingId, req.valid.body.reason, req.user)),
  collect: async (req, res) => ok(res, await postings.collectNow(req.valid.params.id)),
  history: async (req, res) => res.json(await connections.history(await connections.load(req.valid.params.id, 'tally'), req.valid.query)),

  // ---- Tally Bridge ----
  pair: async (req, res) => ok(res, await tally.pair(req.valid.body)),
  heartbeat: async (req, res) => ok(res, await tally.heartbeat(req.integration, req.valid.body)),
  masters: async (req, res) => ok(res, await tally.receiveMasters(req.integration, req.valid.body)),
  stockRead: async (req, res) => ok(res, await tally.receiveStock(req.integration, req.valid.body)),
  lease: async (req, res) => ok(res, await postings.lease(req.integration, req.valid.body)),
  result: async (req, res) => ok(res, await postings.result(req.integration, req.valid.params.id, req.valid.body)),
  bridgeLog: async (req, res) => ok(res, await tally.bridgeLog(req.integration, req.valid.body)),
};
