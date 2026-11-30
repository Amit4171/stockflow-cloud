// Last stop for every request: turns known errors (AppError, validation,
// duplicate keys, bad ids) into clean JSON and hides internals on real bugs.

const mongoose = require('mongoose');
const AppError = require('../utils/AppError');
const env = require('../config/env');
const { captureError } = require('../utils/monitoring');

function notFound(req, _res, next) {
  next(new AppError(404, `No route for ${req.method} ${req.originalUrl}`, 'ROUTE_NOT_FOUND'));
}

// Translates the errors we expect into clean API responses. Anything else is a
// bug: log it and return a generic 500 without leaking internals.
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  let error = err;

  if (err?.code === 11000) {
    const fields = Object.keys(err.keyValue || err.keyPattern || {}).join(', ');
    error = AppError.conflict(`A record with the same ${fields || 'key'} already exists`, 'DUPLICATE_KEY', err.keyValue);
  } else if (err?.code === 121) {
    error = AppError.conflict('Operation would leave stock in an invalid state', 'STOCK_CONSTRAINT');
  } else if (err instanceof mongoose.Error.ValidationError) {
    const details = Object.values(err.errors).map((e) => ({ field: e.path, message: e.message }));
    error = AppError.badRequest('Some fields are invalid', 'VALIDATION_ERROR', details);
  } else if (err instanceof mongoose.Error.CastError) {
    error = AppError.badRequest(`Invalid value for ${err.path}`, 'INVALID_ID');
  } else if (err?.type === 'entity.parse.failed') {
    error = AppError.badRequest('Request body is not valid JSON', 'INVALID_JSON');
  } else if (err?.type === 'entity.too.large') {
    // body-parser's limit (1 MB for JSON, 10 MB for stock files).
    error = new AppError(413, 'This is too big to send in one go. Stock files can be up to 10 MB.', 'PAYLOAD_TOO_LARGE');
  }

  if (!(error instanceof AppError)) {
    captureError(err, { requestId: req.id, method: req.method, path: req.originalUrl, tenant: req.tenant?._id && String(req.tenant._id) });
    error = new AppError(500, 'Something went wrong on our side', 'INTERNAL_ERROR');
    if (!env.isProduction) error.details = { message: err?.message };
  }

  res.status(error.status).json({
    error: { code: error.code, message: error.message, ...(error.details && { details: error.details }), ...(req.id && { requestId: req.id }) },
  });
}

module.exports = { notFound, errorHandler };
