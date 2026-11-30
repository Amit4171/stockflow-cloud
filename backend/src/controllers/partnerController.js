// HTTP layer for suppliers and customers. Both share the same handlers,
// built by make() from the matching service.

const { suppliers, customers } = require('../services/partnerService');

const make = (service) => ({
  list: async (req, res) => res.json(await service.list(req.valid.query)),
  get: async (req, res) => res.json({ data: await service.get(req.valid.params.id) }),
  create: async (req, res) => res.status(201).json({ data: await service.create(req.valid.body, req.user) }),
  update: async (req, res) => res.json({ data: await service.update(req.valid.params.id, req.valid.body, req.user) }),
});

module.exports = { suppliers: make(suppliers), customers: make(customers) };
