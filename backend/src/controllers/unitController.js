// HTTP layer for business units (locations) and who works in each.

const units = require('../services/unitService');

module.exports = {
  list: async (req, res) => res.json({
    data: await units.listUnits(req.user, {
      includeInactive: req.query.includeInactive === 'true',
      directory: req.query.directory === 'true',
    }),
  }),
  get: async (req, res) => res.json({ data: await units.getUnit(req.valid.params.id, req.user) }),
  create: async (req, res) => res.status(201).json({ data: await units.createUnit(req.valid.body, req.user) }),
  update: async (req, res) => res.json({ data: await units.updateUnit(req.valid.params.id, req.valid.body, req.user) }),
  members: async (req, res) => res.json({ data: await units.unitMembers(req.valid.params.id) }),
};
