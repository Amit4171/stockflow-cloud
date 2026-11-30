// HTTP layer for brands (Stage 9).

const brands = require('../services/brandService');

module.exports = {
  list: async (req, res) => res.json({ data: await brands.listBrands(req.valid.query) }),
  overview: async (req, res) => res.json({ data: await brands.overview(req.user) }),
  get: async (req, res) => res.json({ data: await brands.getBrand(req.valid.params.id) }),
  create: async (req, res) => res.status(201).json({ data: await brands.createBrand(req.valid.body, req.user) }),
  update: async (req, res) => res.json({ data: await brands.updateBrand(req.valid.params.id, req.valid.body, req.user) }),
};
