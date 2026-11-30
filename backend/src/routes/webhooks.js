// Webhooks from connected providers: POST /api/webhooks/<provider>/<key>,
// plus Shopify's app-wide compliance webhooks.
// Mounted before the JSON parser - signatures are checked over the exact
// bytes the provider sent, so the body must arrive untouched.

const express = require('express');
const ctl = require('../controllers/integrationController');
const { webhookLimiter } = require('../security/rateLimits');

const router = express.Router();
router.use(webhookLimiter);
// Shopify's app-wide privacy webhooks (one address for every store); must
// come before the per-connection pattern below, which would also match it.
router.post('/shopify/compliance', express.raw({ type: () => true, limit: '256kb' }), ctl.shopifyCompliance);
router.get('/:provider/:key', ctl.webhookChallenge);
router.post('/:provider/:key', express.raw({ type: () => true, limit: '1mb' }), ctl.receiveWebhook);

module.exports = router;
