// Shared checks for document lines (PO, sales order, transfer): the items
// exist, are active, belong to the right unit and are not listed twice.

const mongoose = require('mongoose');
const { Product } = require('../models');
const AppError = require('../utils/AppError');

// Loads the products referenced by document lines and checks the rules every
// document shares: products exist, are active, belong to the document's unit,
// and appear only once.
async function loadLineProducts(lines, unitId, session, { field = 'product', allowedTypes } = {}) {
  const ids = lines.map((line) => String(line[field]));
  const unique = new Set(ids);
  if (unique.size !== ids.length) {
    throw AppError.badRequest('Each item can only appear once per document', 'DUPLICATE_LINE');
  }

  const products = await Product.find({ _id: { $in: [...unique] } }).session(session);
  const byId = new Map(products.map((p) => [String(p._id), p]));
  const unit = new mongoose.Types.ObjectId(String(unitId));

  for (const id of ids) {
    const product = byId.get(id);
    if (!product) throw AppError.badRequest(`Product ${id} not found`, 'PRODUCT_NOT_FOUND');
    if (!product.unit.equals(unit)) {
      throw AppError.badRequest(`Item ${product.code} belongs to a different business unit`, 'UNIT_MISMATCH');
    }
    if (!product.active) throw AppError.badRequest(`Item ${product.code} is inactive`, 'PRODUCT_INACTIVE');
    if (allowedTypes && !allowedTypes.includes(product.type)) {
      throw AppError.badRequest(`Item ${product.code} (${product.type}) cannot be used here`, 'INVALID_PRODUCT_TYPE');
    }
  }
  return byId;
}

module.exports = { loadLineProducts };
