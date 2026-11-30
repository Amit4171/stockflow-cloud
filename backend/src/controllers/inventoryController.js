// HTTP layer for stock lists, low-stock alerts, the movement ledger and manual
// adjustments. Stock itself only changes inside inventory/inventoryService.js.

const stock = require('../inventory/stockService');

module.exports = {
  list: async (req, res) => res.json(await stock.listInventory(req.valid.query, req.user)),
  lowStock: async (req, res) => res.json({ data: await stock.lowStock(req.valid.query, req.user) }),
  movements: async (req, res) => res.json(await stock.listMovements(req.valid.query, req.user)),
  adjust: async (req, res) => res.status(201).json({ data: await stock.adjustStock(req.valid.body, req.user) }),
  move: async (req, res) => res.status(201).json({ data: await stock.moveStock(req.valid.body, req.user) }),
  hold: async (req, res) => res.status(201).json({ data: await stock.holdStock(req.valid.body, req.user) }),
  release: async (req, res) => res.status(201).json({ data: await stock.holdStock(req.valid.body, req.user, { release: true }) }),
  safety: async (req, res) => res.json({ data: await stock.setSafety(req.valid.body, req.user) }),
};
