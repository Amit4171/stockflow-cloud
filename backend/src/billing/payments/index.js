// Picks the payment gateway: real Razorpay when keys are set, otherwise the
// test gateway (only when env allows it).

const env = require('../../config/env');
const AppError = require('../../utils/AppError');

// Real Razorpay when keys are configured, otherwise the test gateway (if allowed).
function gateway() {
  if (env.paymentProvider === 'razorpay') return require('./razorpay');
  if (env.mockPaymentsEnabled) return require('./mock');
  throw new AppError(503, 'Online payments are not configured yet. Please pay by bank transfer and we will activate your plan.', 'PAYMENTS_UNAVAILABLE');
}

module.exports = { gateway };
