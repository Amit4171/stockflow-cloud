// The API the Tally Bridge (tally-bridge/ on the customer's PC) talks to.
// Mounted before the normal JSON parser and user login: the bridge has its
// own token (integrations/tally/bridgeAuth.js) and item lists can be large.

const express = require('express');
const { Router } = express;
const validate = require('../middleware/validate');
const { authLimiter } = require('../security/rateLimits');
const { bridgeAuth } = require('../integrations/tally/bridgeAuth');
const v = require('../validators/integrationValidators');
const { idParam } = require('../validators/common');
const tally = require('../controllers/tallyController');

const router = Router();
router.use(express.json({ limit: '10mb' }));

// Public, but only useful with a fresh pairing code; rate limited like login.
router.post('/pair', authLimiter, validate({ body: v.bridgePair }), tally.pair);

router.use(bridgeAuth);
router.post('/heartbeat', validate({ body: v.bridgeHeartbeat }), tally.heartbeat);
router.post('/masters', validate({ body: v.bridgeMasters }), tally.masters);
router.post('/stock', validate({ body: v.bridgeStock }), tally.stockRead);
router.post('/postings/lease', validate({ body: v.bridgeLease }), tally.lease);
router.post('/postings/:id/result', validate({ params: idParam, body: v.bridgeResult }), tally.result);
router.post('/log', validate({ body: v.bridgeLog }), tally.bridgeLog);

module.exports = router;
