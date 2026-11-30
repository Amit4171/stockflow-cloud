// HTTP layer for stock transfers between business units.

const transfers = require('../services/transferService');

module.exports = {
  list: async (req, res) => res.json(await transfers.listTransfers(req.valid.query, req.user)),
  get: async (req, res) => res.json({ data: await transfers.getTransfer(req.valid.params.id, req.user) }),
  create: async (req, res) => res.status(201).json({ data: await transfers.createTransfer(req.valid.body, req.user) }),
  dispatch: async (req, res) => res.json({ data: await transfers.dispatchTransfer(req.valid.params.id, req.user) }),
  receive: async (req, res) => res.json({ data: await transfers.receiveTransfer(req.valid.params.id, req.user, req.valid.body) }),
  cancel: async (req, res) => res.json({ data: await transfers.cancelTransfer(req.valid.params.id, req.user, req.valid.body) }),
};
