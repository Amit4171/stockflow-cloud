// HTTP layer for company-level SKUs (one code across all business units).

const skus = require('../services/companySkuService');

module.exports = {
  list: async (req, res) => res.json(await skus.listSkus(req.valid.query, req.user)),
  get: async (req, res) => res.json({ data: await skus.getSku(req.valid.params.id, req.user) }),
  create: async (req, res) => res.status(201).json({ data: await skus.createSku(req.valid.body, req.user) }),
  update: async (req, res) => res.json({ data: await skus.updateSku(req.valid.params.id, req.valid.body, req.user) }),
};
