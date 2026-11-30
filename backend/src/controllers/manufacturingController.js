// HTTP layer for bills of materials (BOM) and production orders.
// See services/bomService.js and services/productionService.js for the rules.

const boms = require('../services/bomService');
const production = require('../services/productionService');

module.exports = {
  listBoms: async (req, res) => res.json(await boms.listBoms(req.valid.query, req.user)),
  getBom: async (req, res) => res.json({ data: await boms.getBom(req.valid.params.id, req.user) }),
  createBom: async (req, res) => res.status(201).json({ data: await boms.createBom(req.valid.body, req.user) }),
  deactivateBom: async (req, res) => res.json({ data: await boms.deactivateBom(req.valid.params.id, req.user) }),

  listOrders: async (req, res) => res.json(await production.listProductionOrders(req.valid.query, req.user)),
  getOrder: async (req, res) => res.json({ data: await production.getProductionOrder(req.valid.params.id, req.user) }),
  createOrder: async (req, res) => res.status(201).json({ data: await production.createProductionOrder(req.valid.body, req.user) }),
  startOrder: async (req, res) => res.json({ data: await production.startProductionOrder(req.valid.params.id, req.user) }),
  completeOrder: async (req, res) => res.json({ data: await production.completeProductionOrder(req.valid.params.id, req.valid.body, req.user) }),
  cancelOrder: async (req, res) => res.json({ data: await production.cancelProductionOrder(req.valid.params.id, req.user) }),
};
