// "Connect with Amazon": the SP-API website authorisation workflow, using
// StockFlow's own public SP-API app (AMAZON_SP_APP_ID, AMAZON_LWA_CLIENT_ID,
// AMAZON_LWA_CLIENT_SECRET).
//   1. https://<seller central>/apps/authorize/consent?application_id&state
//      (+ version=beta while the app is in Draft)
//   2. Amazon calls our log-in address (/api/oauth/amazon/login) with
//      amazon_callback_uri, amazon_state, selling_partner_id; we send the
//      browser back to amazon_callback_uri with amazon_state, our state and
//      redirect_uri.
//   3. Amazon sends state, selling_partner_id, spapi_oauth_code to the
//      callback. The code lasts 5 minutes; it is swapped at once at Login
//      with Amazon for a refresh token (grant_type=authorization_code).
// Register both addresses on the app in the Solution Provider Portal:
//   Log-in URI:    <APP_URL>/api/oauth/amazon/login
//   Redirect URI:  <APP_URL>/api/oauth/amazon/callback

const env = require('../../config/env');
const AppError = require('../../utils/AppError');
const { IntegrationError } = require('../core/errors');
const { isAmazonUrl } = require('../core/oauth');
const { marketplace, LWA_URL } = require('./client');

const appMissing = () => [['AMAZON_SP_APP_ID', env.amazonAppId], ['AMAZON_LWA_CLIENT_ID', env.amazonLwaClientId], ['AMAZON_LWA_CLIENT_SECRET', env.amazonLwaClientSecret]]
  .filter(([, v]) => !v).map(([k]) => k);
const beta = () => (env.amazonAppDraft ? { version: 'beta' } : {});

module.exports = {
  label: 'Connect with Amazon',
  // Amazon tells us the seller id (selling_partner_id) on the way back.
  fillsAccount: true,
  appMissing,

  authorizeUrl({ state, settings }) {
    let m;
    try {
      m = marketplace(settings);
    } catch (err) {
      throw AppError.badRequest(err.message, 'MARKETPLACE_INVALID');
    }
    return `https://${m.sellerCentral}/apps/authorize/consent?${new URLSearchParams({ application_id: env.amazonAppId, state, ...beta() })}`;
  },

  loginStep({ query, state, redirectUri }) {
    const back = String(query.amazon_callback_uri || '');
    if (!isAmazonUrl(back) || !query.amazon_state) throw AppError.badRequest('This is not a genuine Amazon authorisation request', 'OAUTH_LOGIN_INVALID');
    const url = new URL(back);
    for (const [k, v] of Object.entries({ redirect_uri: redirectUri, amazon_state: String(query.amazon_state), state, ...beta() })) url.searchParams.set(k, v);
    return url.toString();
  },

  async exchange({ query, redirectUri, http }) {
    const code = query.spapi_oauth_code;
    if (!code) throw new IntegrationError('Amazon sent no authorisation code', { code: 'OAUTH_NO_CODE' });
    const res = await http({
      method: 'POST',
      url: LWA_URL,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: String(code), redirect_uri: redirectUri, client_id: env.amazonLwaClientId, client_secret: env.amazonLwaClientSecret }).toString(),
      label: 'Login with Amazon',
    });
    if (!res.body?.refresh_token) throw new IntegrationError('Login with Amazon did not return a refresh token', { code: 'PROVIDER_AUTH', auth: true });
    return {
      // Belongs to StockFlow's app: typed-in app keys no longer apply.
      credentials: { refreshToken: res.body.refresh_token, lwaClientId: '', lwaClientSecret: '' },
      account: query.selling_partner_id ? String(query.selling_partner_id) : undefined,
    };
  },
};
