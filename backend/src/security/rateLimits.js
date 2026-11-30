// Request rate limits. Each limiter protects one kind of abuse:
//   api      - a runaway script or scraper hammering the whole API
//   auth     - password guessing on login / sign-up
//   reset    - flooding someone's inbox with password-reset emails
//   payments - spamming the payment gateway with orders
//   webhooks - junk sent to a connector's webhook address (providers send in
//              bursts, so this is generous and counted per address)
// All are skipped in tests, which fire hundreds of requests on purpose.

const rateLimit = require('express-rate-limit');
const env = require('../config/env');

function limiter(windowMinutes, limit, message, extra = {}) {
  return rateLimit({
    ...extra,
    windowMs: windowMinutes * 60 * 1000,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => env.isTest,
    message: { error: { code: 'RATE_LIMITED', message } },
  });
}

const apiLimiter = limiter(5, env.apiRateLimit, 'Too many requests, please slow down for a minute');
const authLimiter = limiter(15, 30, 'Too many attempts, try again in a few minutes');
const resetLimiter = limiter(15, 5, 'Too many password reset requests, try again later');
const payLimiter = limiter(10, 20, 'Too many payment attempts, try again in a few minutes');

const webhookLimiter = limiter(1, 600, 'Too many webhook deliveries to this address', {
  keyGenerator: (req) => `webhook:${req.path}`,
});

module.exports = { apiLimiter, authLimiter, resetLimiter, payLimiter, webhookLimiter };
