// One error type for every expected failure, carrying an HTTP status and a
// machine-readable code (e.g. INSUFFICIENT_STOCK) the frontend can act on.

class AppError extends Error {
  constructor(status, message, code = 'ERROR', details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }

  static badRequest(message, code = 'BAD_REQUEST', details) {
    return new AppError(400, message, code, details);
  }

  static unauthorized(message = 'Authentication required') {
    return new AppError(401, message, 'UNAUTHORIZED');
  }

  static forbidden(message = 'You are not allowed to do that', code = 'FORBIDDEN') {
    return new AppError(403, message, code);
  }

  static notFound(what = 'Resource') {
    return new AppError(404, `${what} not found`, 'NOT_FOUND');
  }

  static conflict(message, code = 'CONFLICT', details) {
    return new AppError(409, message, code, details);
  }

  // 402 Payment Required: the request is fine, the subscription doesn't cover
  // it. The client turns these into an "upgrade" prompt instead of an error.
  static paymentRequired(message, code = 'PLAN_REQUIRED', details) {
    return new AppError(402, message, code, details);
  }
}

module.exports = AppError;
