// Browser side of "Connect with ..." (see integrations/core/oauth.js).

const service = require('../integrations/integrationService');
const oauth = require('../integrations/core/oauth');
const env = require('../config/env');
const logger = require('../utils/logger');

const cookieOptions = () => ({
  httpOnly: true,
  sameSite: 'lax', // sent on the provider's top-level redirect back to us
  secure: env.appUrl.startsWith('https://'),
  path: '/api/oauth',
  maxAge: oauth.STATE_TTL_MS,
});

function readCookie(req, name) {
  const pair = String(req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  return pair ? decodeURIComponent(pair.slice(name.length + 1)) : '';
}

const failed = (res, err) => res.redirect(302, oauth.screenUrl(err.connectionId, 'failed', err.message));

module.exports = {
  // POST /api/integrations/:id/oauth/start (logged in, integrations:manage).
  // The cookie set here is checked at begin and at the callback.
  start: async (req, res) => {
    const { url, state } = await service.oauthStart(req.valid.params.id, req.user);
    res.cookie(oauth.COOKIE, state, cookieOptions());
    res.set('Cache-Control', 'no-store');
    res.json({ data: { url } });
  },

  begin: async (req, res) => {
    try {
      const { url } = await service.oauthBegin(req.params.provider, String(req.query.state || ''), readCookie(req, oauth.COOKIE));
      res.redirect(302, url);
    } catch (err) {
      failed(res, err);
    }
  },

  login: async (req, res) => {
    try {
      const { url } = await service.oauthLogin(req.params.provider, req.query, readCookie(req, oauth.COOKIE));
      res.redirect(302, url);
    } catch (err) {
      failed(res, err);
    }
  },

  callback: async (req, res) => {
    res.clearCookie(oauth.COOKIE, { ...cookieOptions(), maxAge: undefined });
    let outcome;
    try {
      outcome = await service.oauthFinish(req.params.provider, req.query, readCookie(req, oauth.COOKIE));
    } catch (err) {
      // A person is waiting on this page: log the bug, send them back.
      logger.error('OAuth callback failed', { err, provider: req.params.provider, requestId: req.id });
      outcome = { connectionId: null, problem: 'Something went wrong on our side. Please try again.' };
    }
    res.redirect(302, oauth.screenUrl(outcome.connectionId, outcome.problem ? 'failed' : 'connected', outcome.problem));
  },
};
