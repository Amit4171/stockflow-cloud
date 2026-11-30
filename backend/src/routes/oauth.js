// "Connect with ..." browser visits: /api/oauth/<provider>/begin | login |
// callback. Public (no login): the one-time state links each visit to the
// connection an admin asked to connect - see integrations/core/oauth.js.
// Every answer is a redirect, because a person's browser is on the other end.

const { Router } = require('express');
const ctl = require('../controllers/oauthController');

const router = Router();
// The code and state are in the address; never pass it on to another site.
router.use((_req, res, next) => {
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Cache-Control', 'no-store');
  next();
});
router.get('/:provider/begin', ctl.begin);
router.get('/:provider/login', ctl.login);
router.get('/:provider/callback', ctl.callback);

module.exports = router;
