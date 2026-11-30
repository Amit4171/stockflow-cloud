// Test payment gateway so the buy/upgrade flow works without Razorpay keys.
// Never enabled in production unless ALLOW_MOCK_PAYMENTS=true is set on purpose.

const crypto = require('node:crypto');
const env = require('../../config/env');
const { checkoutSignature, verifyCheckout } = require('./signature');

// A stand-in for Razorpay so the whole buy/upgrade flow works on a laptop with
// no keys. It signs exactly the way Razorpay does, so the verify path being
// tested is the real one. Only enabled when env.mockPaymentsEnabled is true,
// which is never the case in production unless someone sets it on purpose.
const secret = crypto.createHash('sha256').update(`mock-gateway:${env.jwtSecret}`).digest('hex');
const orders = new Map(); // orderId -> amount, so "paying" a made-up order fails

module.exports = {
  name: 'mock',
  publicKey: () => 'rzp_test_mock',

  async createOrder({ amount }) {
    const id = `order_mock_${crypto.randomBytes(7).toString('hex')}`;
    orders.set(id, amount);
    return { id, amount, currency: 'INR' };
  },

  // What the fake checkout window calls when the user clicks "Pay".
  simulatePayment(orderId) {
    if (!orders.has(orderId)) return null;
    const paymentId = `pay_mock_${crypto.randomBytes(7).toString('hex')}`;
    return { orderId, paymentId, signature: checkoutSignature(orderId, paymentId, secret) };
  },

  verifyCheckout: (payload) => verifyCheckout(payload, secret),

  async confirmPayment(_paymentId, { orderId, amount }) {
    return { ok: orders.get(orderId) === amount, method: 'test', status: 'captured' };
  },

  verifyWebhook: () => false,
};
