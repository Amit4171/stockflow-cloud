// "Connect with Shopify": Shopify's authorization code grant, using
// StockFlow's own Shopify app (SHOPIFY_API_KEY / SHOPIFY_API_SECRET).
//   1. https://{shop}/admin/oauth/authorize?client_id&scope&redirect_uri&state
//   2. Shopify returns ?code&hmac&shop&state&timestamp&host to our callback;
//      the hmac (hex HMAC-SHA256 of the other parameters, sorted) proves the
//      reply came from Shopify.
//   3. POST https://{shop}/admin/oauth/access_token {client_id, client_secret,
//      code} -> { access_token, scope }: an offline token for this store.
// Webhooks for stores connected this way are signed with the same app secret.

const crypto = require('crypto');
const env = require('../../config/env');
const AppError = require('../../utils/AppError');
const { IntegrationError } = require('../core/errors');
const { safeEqual } = require('../../security/crypto');
const { shopDomain } = require('./client');

const appMissing = () => [['SHOPIFY_API_KEY', env.shopifyApiKey], ['SHOPIFY_API_SECRET', env.shopifyApiSecret]].filter(([, v]) => !v).map(([k]) => k);

function domainOrBadRequest(account) {
  if (!account) throw AppError.badRequest('Enter the shop domain (my-store.myshopify.com) and save, then connect', 'SHOP_DOMAIN_REQUIRED');
  try {
    return shopDomain(account);
  } catch (err) {
    throw AppError.badRequest(err.message, 'SHOP_DOMAIN_INVALID');
  }
}

function queryHmacValid(query, secret) {
  const { hmac, signature, ...rest } = query; // eslint-disable-line no-unused-vars
  const message = Object.keys(rest).sort().map((k) => `${k}=${Array.isArray(rest[k]) ? rest[k].join(',') : rest[k]}`).join('&');
  const expected = crypto.createHmac('sha256', secret).update(message).digest('hex');
  return Boolean(hmac && secret) && safeEqual(String(hmac), expected);
}

// Shopify leaves read_x out of the granted list when write_x is granted.
function missingScopes(granted, wanted) {
  const have = new Set(String(granted || '').split(',').map((s) => s.trim()).filter(Boolean));
  return wanted.filter((s) => !have.has(s) && !(s.startsWith('read_') && have.has(`write_${s.slice(5)}`)));
}

module.exports = {
  label: 'Connect with Shopify',
  appMissing,

  authorizeUrl({ state, redirectUri, account }) {
    const shop = domainOrBadRequest(account);
    const q = new URLSearchParams({ client_id: env.shopifyApiKey, scope: env.shopifyScopes, redirect_uri: redirectUri, state });
    return `https://${shop}/admin/oauth/authorize?${q}`;
  },

  async exchange({ query, account, http }) {
    if (!queryHmacValid(query, env.shopifyApiSecret)) throw new IntegrationError('The reply did not carry Shopify\'s signature', { code: 'OAUTH_SIGNATURE_INVALID' });
    const shop = shopDomain(query.shop);
    if (account && shopDomain(account) !== shop) throw new IntegrationError(`Shopify answered for ${shop}, but this connection is for ${account}`, { code: 'OAUTH_SHOP_MISMATCH' });
    if (!query.code) throw new IntegrationError('Shopify sent no authorisation code', { code: 'OAUTH_NO_CODE' });
    const res = await http({
      method: 'POST', url: `https://${shop}/admin/oauth/access_token`, json: { client_id: env.shopifyApiKey, client_secret: env.shopifyApiSecret, code: String(query.code) }, label: 'Shopify',
    });
    if (!res.body?.access_token) throw new IntegrationError('Shopify did not return an access token', { code: 'PROVIDER_AUTH', auth: true });
    const lacking = missingScopes(res.body.scope, env.shopifyScopes.split(',').map((s) => s.trim()));
    if (lacking.length) throw new IntegrationError(`The store did not grant: ${lacking.join(', ')}`, { code: 'OAUTH_SCOPES_MISSING' });
    // The token belongs to StockFlow's app: any typed-in app keys no longer apply.
    return { credentials: { accessToken: res.body.access_token, clientId: '', clientSecret: '' }, account: shop };
  },
};

module.exports.queryHmacValid = queryHmacValid;
module.exports.missingScopes = missingScopes;
