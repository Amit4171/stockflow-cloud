// Razorpay signature checks for checkout results and webhooks (HMAC SHA-256,
// compared in constant time). This is what stops fake "payment done" calls.

const crypto = require('node:crypto');

const hmac = (secret, payload) => crypto.createHmac('sha256', secret).update(payload).digest('hex');

// Constant-time compare, so the time a wrong signature takes to reject leaks
// nothing about how much of it was right.
function safeEqual(expectedHex, givenHex) {
  if (typeof givenHex !== 'string' || !/^[0-9a-f]+$/i.test(givenHex)) return false;
  const a = Buffer.from(expectedHex, 'hex');
  const b = Buffer.from(givenHex, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Razorpay Checkout's success handler gets order id, payment id and a
// signature = HMAC_SHA256(order_id + "|" + payment_id, key_secret).
const checkoutSignature = (orderId, paymentId, secret) => hmac(secret, `${orderId}|${paymentId}`);

const verifyCheckout = ({ orderId, paymentId, signature }, secret) =>
  safeEqual(checkoutSignature(orderId, paymentId, secret), signature);

// Webhooks are signed over the raw request body, byte for byte - which is why
// the webhook route gets express.raw() instead of the JSON parser.
const verifyWebhook = (rawBody, signature, secret) => safeEqual(hmac(secret, rawBody), signature);

module.exports = { hmac, checkoutSignature, verifyCheckout, verifyWebhook };
