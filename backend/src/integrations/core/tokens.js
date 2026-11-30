// Short-lived access tokens (Shopify client credentials: 24 h, Amazon LWA:
// 1 h, Flipkart: ~60 days) are fetched when needed and kept in memory only -
// never in the database. Each server process asks for its own; that is what
// the providers expect.
//
// withToken(key, fetchToken, call):
//   - reuses a cached token until a minute before it expires
//   - if the provider refuses a cached token (revoked early, rotated secret),
//     drops it and tries once more with a fresh one
// The key includes a hash of the credentials, so saving new ones never
// reuses a token minted with the old ones.

const { sha256 } = require('../../security/crypto');

const EARLY_MS = 60 * 1000;
const cache = new Map(); // key -> { token, expiresAt }
const pending = new Map(); // key -> Promise (one fetch at a time per key)

const keyFor = (connectionId, ...secrets) => `${connectionId}:${sha256(secrets.join('\u0000')).slice(0, 16)}`;

async function fresh(key, fetchToken) {
  if (!pending.has(key)) {
    pending.set(key, (async () => {
      try {
        const { token, expiresInSec } = await fetchToken();
        cache.set(key, { token, expiresAt: Date.now() + Math.max(60, Number(expiresInSec) || 3600) * 1000 });
        return token;
      } finally {
        pending.delete(key);
      }
    })());
  }
  return pending.get(key);
}

async function withToken(key, fetchToken, call) {
  const hit = cache.get(key);
  if (hit && hit.expiresAt - EARLY_MS > Date.now()) {
    try {
      return await call(hit.token);
    } catch (err) {
      if (!err.auth) throw err;
      cache.delete(key);
    }
  }
  return call(await fresh(key, fetchToken));
}

const clear = () => cache.clear();

module.exports = { withToken, keyFor, clear };
