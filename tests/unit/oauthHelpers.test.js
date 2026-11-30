// Pure helpers of "Connect with ..." (the full flow is in
// tests/integration/oauth.test.js).

const crypto = require('crypto');
const { isAmazonUrl, parseState, screenUrl } = require('../../backend/src/integrations/core/oauth');
const { queryHmacValid, missingScopes } = require('../../backend/src/integrations/shopify/oauth');
const env = require('../../backend/src/config/env');

describe('core/oauth', () => {
  test('only https Amazon addresses are followed in the Amazon log-in step', () => {
    expect(isAmazonUrl('https://sellercentral.amazon.in/apps/authorize/confirm/x')).toBe(true);
    expect(isAmazonUrl('https://sellercentral-europe.amazon.com/apps/authorize/confirm/x')).toBe(true);
    expect(isAmazonUrl('http://sellercentral.amazon.in/x')).toBe(false);
    expect(isAmazonUrl('https://amazon.in.evil.com/x')).toBe(false);
    expect(isAmazonUrl('https://evilamazon.com/x')).toBe(false);
    expect(isAmazonUrl('https://sellercentral.amazon.in@evil.com/x')).toBe(false);
    expect(isAmazonUrl('not a url')).toBe(false);
  });

  test('state is "<connection id>.<nonce>"; anything else is rejected', () => {
    const id = '6730f0a1b2c3d4e5f6a7b8c9';
    expect(parseState(`${id}.abcDEF_123-xyzabcDEF_123-xyzab`)).toMatchObject({ connectionId: id });
    expect(parseState('nonsense')).toBeNull();
    expect(parseState(`${id}.`)).toBeNull();
    expect(parseState('')).toBeNull();
    expect(parseState(undefined)).toBeNull();
  });

  test('the landing address stays on our own site', () => {
    const u = new URL(screenUrl('abc', 'failed', 'Flipkart said: no'));
    expect(u.origin).toBe(new URL(env.appUrl).origin);
    expect(u.pathname).toBe('/integrations/abc');
    expect(u.searchParams.get('reason')).toBe('Flipkart said: no');
    expect(new URL(screenUrl(null, 'failed', 'x')).pathname).toBe('/integrations');
  });
});

describe('Shopify OAuth reply checks', () => {
  const secret = 'hush';
  const sign = (q) => crypto.createHmac('sha256', secret).update(Object.keys(q).sort().map((k) => `${k}=${q[k]}`).join('&')).digest('hex');

  test('hmac over the sorted parameters (without hmac itself) with the app secret', () => {
    const q = { shop: 'a.myshopify.com', code: 'c', timestamp: '1', state: 's' };
    expect(queryHmacValid({ ...q, hmac: sign(q) }, secret)).toBe(true);
    expect(queryHmacValid({ ...q, code: 'other', hmac: sign(q) }, secret)).toBe(false);
    expect(queryHmacValid({ ...q, hmac: sign(q) }, '')).toBe(false);
    expect(queryHmacValid(q, secret)).toBe(false);
  });

  test('a granted write scope covers its read scope', () => {
    expect(missingScopes('write_inventory,read_products,read_orders,read_locations', ['read_products', 'read_inventory', 'write_inventory', 'read_locations', 'read_orders'])).toEqual([]);
    expect(missingScopes('read_products', ['read_products', 'read_orders'])).toEqual(['read_orders']);
  });
});
