// "Connect with Shopify / Amazon / Flipkart": the provider's own consent
// screen instead of typed-in keys. This is how a multi-company service like
// StockFlow Cloud is meant to connect to a seller's account - the seller
// signs in at the provider and approves StockFlow's app; StockFlow never
// sees their password and the seller can revoke access there at any time.
//
// The flow (routes/oauth.js, integrationService.oauthStart/oauthFinish):
//   1. An admin presses the button (a logged-in API call). We make a
//      one-time value, keep only its hash on the connection, put the value
//      in a short-lived HttpOnly cookie on that answer, and return
//      /api/oauth/<provider>/begin?state=...
//   2. begin (a top-level browser visit) checks the cookie matches and
//      sends the browser to the provider's consent page.
//   3. (Amazon only) Amazon first calls our log-in address; we answer by
//      sending the browser back to Amazon with our state from the cookie.
//   4. The provider sends the browser to /api/oauth/<provider>/callback with
//      a code and our state. We check the state against the stored hash
//      (one use, 15 minutes) and the cookie, swap the code for long-lived
//      credentials, store them encrypted, and send the browser to the
//      connection's screen.
//
// The cookie is what ties the trip to the admin's own browser: a consent
// link sent to somebody else (to attach *their* store to the sender's
// company) fails at begin or at the callback, because that browser never
// received the cookie from a logged-in StockFlow answer.

const { IntegrationConnection } = require('../../models');
const env = require('../../config/env');
const { runAsSystem } = require('../../security/tenantContext');
const { randomToken, sha256, safeEqual } = require('../../security/crypto');
const AppError = require('../../utils/AppError');
const clock = require('../../utils/clock');
const registry = require('./registry');

const STATE_TTL_MS = 15 * 60 * 1000;
const COOKIE = 'sf_oauth_state';

const redirectUri = (provider) => `${env.appUrl}/api/oauth/${provider}/callback`;
const beginUrl = (provider, state) => `${env.appUrl}/api/oauth/${provider}/begin?state=${encodeURIComponent(state)}`;

function newState(conn) {
  const nonce = randomToken(24);
  return { state: `${conn._id}.${nonce}`, stateHash: sha256(nonce) };
}

function parseState(state) {
  const m = /^([a-f0-9]{24})\.([A-Za-z0-9_-]{16,64})$/.exec(String(state || ''));
  return m ? { connectionId: m[1], nonce: m[2] } : null;
}

// The connection a state belongs to, if the state is genuine and fresh.
// Returns { conn, problem } - problem is a person-readable reason or null.
// The state must come back in the browser that started it: the cookie set
// when the admin pressed the button. Returns the problem, or null.
function browserProblem(state, cookieState) {
  if (cookieState && safeEqual(String(cookieState), String(state || ''))) return null;
  return 'This approval was not started in this browser. Open the connection in StockFlow and press the button again here.';
}

async function findPending(provider, state) {
  const parsed = parseState(state);
  if (!parsed || !registry.has(provider)) return { conn: null, problem: 'The link is not valid. Start again from the connection\'s Credentials tab.' };
  const conn = await runAsSystem(() => IntegrationConnection.findOne({ _id: parsed.connectionId, provider }));
  if (!conn) return { conn: null, problem: 'The connection no longer exists.' };
  const stored = conn.oauth?.stateHash;
  if (!stored || !safeEqual(sha256(parsed.nonce), stored)) return { conn, problem: 'This authorisation was already used or replaced by a newer one. Start again.' };
  if (!conn.oauth.startedAt || clock.now() - new Date(conn.oauth.startedAt) > STATE_TTL_MS) return { conn, problem: 'The authorisation took longer than 15 minutes. Start again.' };
  return { conn, problem: null };
}

// Amazon's log-in step sends the browser on to an Amazon address it names;
// only real Amazon addresses are followed (no open redirect).
function isAmazonUrl(uri) {
  try {
    const u = new URL(uri);
    return u.protocol === 'https:' && /(^|\.)amazon\.(com|in|ae|sa|co\.uk|de|ca|sg|com\.au|co\.jp|fr|it|es|nl|se|pl|com\.tr|com\.br|com\.mx|eg)$/.test(u.hostname);
  } catch {
    return false;
  }
}

// Where the browser lands afterwards: the connection's screen, with the
// outcome for the screen to show.
function screenUrl(connectionId, outcome, reason) {
  const base = connectionId ? `${env.appUrl}/integrations/${connectionId}` : `${env.appUrl}/integrations`;
  const q = new URLSearchParams({ oauth: outcome });
  if (reason) q.set('reason', String(reason).slice(0, 300));
  return `${base}?${q}`;
}

function assertReady(def, mode) {
  if (!def.oauth) throw AppError.badRequest(`${def.label} has no "Connect" button - enter the credentials instead`, 'NOT_SUPPORTED');
  if (!['sandbox', 'live'].includes(mode)) throw AppError.conflict('Switch the connection to Sandbox or Live first - Simulated mode needs no authorisation', 'OAUTH_NEEDS_REAL_MODE');
  const missing = def.oauth.appMissing(mode);
  if (missing.length) {
    // The operator needs the names; the customer gets a plain message.
    console.warn(`[oauth] ${def.label} ${mode} app not configured: set ${missing.join(', ')}`);
    throw AppError.conflict(`"${def.oauth.label}" is not set up on this StockFlow server yet. Enter your own app's credentials below, or ask your StockFlow administrator.`, 'OAUTH_APP_NOT_CONFIGURED');
  }
}

module.exports = { STATE_TTL_MS, COOKIE, redirectUri, beginUrl, newState, parseState, findPending, browserProblem, isAmazonUrl, screenUrl, assertReady };
