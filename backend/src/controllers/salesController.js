// HTTP layer for sales orders (create, dispatch, invoice, cancel) and invoices.

const sales = require('../services/salesService');

module.exports = {
  list: async (req, res) => res.json(await sales.listSalesOrders(req.valid.query, req.user)),
  get: async (req, res) => res.json({ data: await sales.getSalesOrder(req.valid.params.id, req.user) }),
  create: async (req, res) => res.status(201).json({ data: await sales.createSalesOrder(req.valid.body, req.user) }),
  dispatch: async (req, res) => res.json({ data: await sales.dispatchSalesOrder(req.valid.params.id, req.user) }),
  invoice: async (req, res) => res.status(201).json({ data: await sales.invoiceSalesOrder(req.valid.params.id, req.valid.body, req.user) }),
  cancel: async (req, res) => res.json({ data: await sales.cancelSalesOrder(req.valid.params.id, req.user) }),
  listInvoices: async (req, res) => res.json(await sales.listInvoices(req.valid.query, req.user)),
  getInvoice: async (req, res) => res.json({ data: await sales.getInvoice(req.valid.params.id, req.user) }),
  payInvoice: async (req, res) => res.json({ data: await sales.markInvoicePaid(req.valid.params.id, req.user) }),
};
