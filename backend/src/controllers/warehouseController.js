// HTTP layer for warehouses inside business units.

const warehouses = require('../services/warehouseService');

module.exports = {
  list: async (req, res) => res.json({ data: await warehouses.listWarehouses(req.valid.query, req.user) }),
  get: async (req, res) => res.json({ data: await warehouses.getWarehouse(req.valid.params.id, req.user) }),
  create: async (req, res) => res.status(201).json({ data: await warehouses.createWarehouse(req.valid.body, req.user) }),
  update: async (req, res) => res.json({ data: await warehouses.updateWarehouse(req.valid.params.id, req.valid.body, req.user) }),
};
