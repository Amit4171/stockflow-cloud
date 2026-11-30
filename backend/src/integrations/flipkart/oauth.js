// "Connect with Flipkart": the authorisation code flow for a third-party
// application - the only way Flipkart allows a service like StockFlow Cloud
// to act for many sellers. StockFlow's partner app: FLIPKART_APP_ID /
// FLIPKART_APP_SECRET (and FLIPKART_SANDBOX_APP_ID / _SECRET for sandbox).
//   1. <host>/oauth-service/oauth/authorize?client_id&redirect_uri
//      &response_type=code&scope=Seller_Api&state
//   2. Flipkart returns ?code&state to the callback (the redirect URL
//      registered on the app: <APP_URL>/api/oauth/flipkart/callback).
//   3. GET <host>/oauth-service/oauth/token?redirect_uri&grant_type=
//      authorization_code&state&code with HTTP Basic (app id : secret)
//      -> { access_token (60 days), refresh_token (180 days),
//           refresh_token_expires_in }.
// The seller reconnects before the refresh token runs out; the screen warns
// three weeks ahead.

const clock = require('../../utils/clock');
const { IntegrationError } = require('../core/errors');
const { HOSTS, platformApp } = require('./client');

const REFRESH_DAYS = 180;

function appMissing(mode) {
  const app = platformApp(mode);
  return [[app.names[0], app.id], [app.names[1], app.secret]].filter(([, v]) => !v).map(([k]) => k);
}

const host = (mode) => HOSTS[mode === 'sandbox' ? 'sandbox' : 'live'];

module.exports = {
  label: 'Connect with Flipkart',
  appMissing,
  platformApp,

  authorizeUrl({ state, redirectUri, mode }) {
    const q = new URLSearchParams({ client_id: platformApp(mode).id, redirect_uri: redirectUri, response_type: 'code', scope: 'Seller_Api', state });
    return `${host(mode)}/oauth-service/oauth/authorize?${q}`;
  },

  async exchange({ query, redirectUri, mode, http }) {
    if (!query.code) throw new IntegrationError('Flipkart sent no authorisation code', { code: 'OAUTH_NO_CODE' });
    const app = platformApp(mode);
    const res = await http({
      method: 'GET',
      url: `${host(mode)}/oauth-service/oauth/token`,
      query: { redirect_uri: redirectUri, grant_type: 'authorization_code', state: String(query.state), code: String(query.code) },
      headers: { authorization: `Basic ${Buffer.from(`${app.id}:${app.secret}`).toString('base64')}` },
      label: 'Flipkart login',
    });
    if (!res.body?.refresh_token) throw new IntegrationError('Flipkart did not return a refresh token', { code: 'PROVIDER_AUTH', auth: true });
    const seconds = Number(res.body.refresh_token_expires_in) || REFRESH_DAYS * 24 * 3600;
    return {
      // Belongs to StockFlow's app: typed-in self-access keys no longer apply.
      credentials: { refreshToken: res.body.refresh_token, appId: '', appSecret: '' },
      refreshExpiresAt: new Date(clock.now().getTime() + seconds * 1000),
    };
  },
};
