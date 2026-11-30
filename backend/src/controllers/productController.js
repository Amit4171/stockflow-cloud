// HTTP layer for items (raw materials, components, finished goods).

const products = require('../services/productService');

module.exports = {
  list: async (req, res) => res.json(await products.listProducts(req.valid.query, req.user)),
  get: async (req, res) => res.json({ data: await products.getProduct(req.valid.params.id, req.user) }),
  equivalents: async (req, res) => res.json({ data: await products.getEquivalents(req.valid.params.id, req.user) }),
  create: async (req, res) => res.status(201).json({ data: await products.createProduct(req.valid.body, req.user) }),
  update: async (req, res) => res.json({ data: await products.updateProduct(req.valid.params.id, req.valid.body, req.user) }),
};
