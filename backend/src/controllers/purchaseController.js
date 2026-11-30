// HTTP layer for purchase orders and goods receipts (GRN).

const purchases = require('../services/purchaseService');
const receipts = require('../services/receiptService');

module.exports = {
  list: async (req, res) => res.json(await purchases.listPurchaseOrders(req.valid.query, req.user)),
  get: async (req, res) => res.json({ data: await purchases.getPurchaseOrder(req.valid.params.id, req.user) }),
  create: async (req, res) => res.status(201).json({ data: await purchases.createPurchaseOrder(req.valid.body, req.user) }),
  cancel: async (req, res) => res.json({ data: await purchases.cancelPurchaseOrder(req.valid.params.id, req.user) }),
  close: async (req, res) => res.json({ data: await purchases.closePurchaseOrder(req.valid.params.id, req.user) }),
  listReceipts: async (req, res) => res.json(await receipts.listReceipts(req.valid.query, req.user)),
  createReceipt: async (req, res) => res.status(201).json({ data: await receipts.createReceipt(req.valid.body, req.user) }),
};
