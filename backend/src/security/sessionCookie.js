// Browser sessions (Stage 11). The login token travels in an HttpOnly cookie
// instead of being kept in localStorage, so script injected into the page
// (XSS) cannot read it and carry it off.
//
// - `SameSite=Strict`: other sites can't make the browser send it. Can be
//   changed with SESSION_COOKIE_SAMESITE (`none` only for an embedded preview,
//   then it is also Secure and Partitioned - see config/env.js).
// - `Path=/api`: only API calls carry it.
// - `Secure` whenever APP_URL is https.
// - It expires when the token inside it does (JWT_EXPIRES_IN, 8 hours).
//
// CSRF: a request authenticated by the cookie alone (no Authorization
// header) must also send `X-Requested-With: StockFlow` on anything other than
// GET/HEAD/OPTIONS. A browser only lets another site add a custom header
// after a CORS preflight, and in production CORS allows only CORS_ORIGIN (or
// no other origin at all), so a forged form post or image tag can't pass.
// SameSite=Strict already keeps the cookie off cross-site requests; the
// header is a second lock for same-site neighbours (other subdomains). API clients keep using
// `Authorization: Bearer <token>` (the token is still returned by login) and
// are not affected.

const jwt = require('jsonwebtoken');
const env = require('../config/env');

const COOKIE = 'sf_session';
const CSRF_HEADER = 'x-requested-with';
const CSRF_VALUE = 'StockFlow';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function options() {
  const sameSite = env.sessionCookieSameSite || 'strict';
  const base = { httpOnly: true, sameSite, secure: env.appUrl.startsWith('https://'), path: '/api' };
  // SameSite=None only works with Secure; Partitioned keeps it to the one
  // site that embeds the app (and lets it work where third-party cookies are blocked).
  return sameSite === 'none' ? { ...base, secure: true, partitioned: true } : base;
}

function set(res, token) {
  const exp = jwt.decode(token)?.exp;
  const maxAge = exp ? Math.max(0, exp * 1000 - Date.now()) : undefined;
  res.cookie(COOKIE, token, { ...options(), ...(maxAge !== undefined && { maxAge }) });
}

function clear(res) {
  res.clearCookie(COOKIE, options());
}

function read(req) {
  const pair = String(req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`));
  return pair ? decodeURIComponent(pair.slice(COOKIE.length + 1)) : '';
}

// True when a cookie-authenticated request may go ahead.
function csrfOk(req) {
  return SAFE_METHODS.has(req.method) || req.headers[CSRF_HEADER] === CSRF_VALUE;
}

module.exports = { COOKIE, CSRF_HEADER, CSRF_VALUE, set, clear, read, csrfOk };
