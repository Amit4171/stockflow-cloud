// Minimal Razorpay client: create an order, fetch a payment.

const env = require('../../config/env');
const AppError = require('../../utils/AppError');
const { verifyCheckout, verifyWebhook } = require('./signature');

const API = 'https://api.razorpay.com/v1';

// The REST API is three calls for us, so plain fetch instead of the SDK.
async function call(method, path, body) {
  const auth = Buffer.from(`${env.razorpayKeyId}:${env.razorpayKeySecret}`).toString('base64');
  let res;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    throw new AppError(502, `Could not reach the payment gateway: ${err.message}`, 'GATEWAY_ERROR');
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new AppError(502, json.error?.description || `Payment gateway error (${res.status})`, 'GATEWAY_ERROR');
  }
  return json;
}

module.exports = {
  name: 'razorpay',
  publicKey: () => env.razorpayKeyId,

  // Amount is in paise and decided by our server - the browser only ever
  // sends which plan it wants.
  createOrder: ({ amount, receipt, notes }) =>
    call('POST', '/orders', { amount, currency: 'INR', receipt, notes }),

  verifyCheckout: (payload) => verifyCheckout(payload, env.razorpayKeySecret),

  // A valid signature proves the ids came from Razorpay; it doesn't prove the
  // money was captured. Ask Razorpay directly before giving anything away.
  async confirmPayment(paymentId, { orderId, amount }) {
    const payment = await call('GET', `/payments/${encodeURIComponent(paymentId)}`);
    const ok = payment.order_id === orderId && payment.amount === amount && payment.currency === 'INR'
      && ['captured', 'authorized'].includes(payment.status);
    return { ok, method: payment.method, status: payment.status };
  },

  verifyWebhook: (raw, signature) => Boolean(env.razorpayWebhookSecret) && verifyWebhook(raw, signature, env.razorpayWebhookSecret),
};
