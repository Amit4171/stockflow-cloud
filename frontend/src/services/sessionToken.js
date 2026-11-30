// Fallback for browsers that refuse the session cookie - mainly the app shown
// inside another site's frame (a hosted preview panel), where the browser
// drops or blocks the cookie and every request after sign-in would be 401.
//
// The login answer already carries the token (for API clients). We keep it in
// this module's memory only - never in localStorage or sessionStorage - and
// send it as `X-Access-Token`, not `Authorization`: hosted-preview proxies
// strip or replace the Authorization header (seen in a real preview panel),
// and the server reads X-Access-Token for exactly that case. Where the cookie
// works (the normal case) both arrive and the server accepts either. A page
// refresh forgets the copy here; the cookie still keeps a normal browser
// signed in.

let token = '';

export function setSessionToken(value) {
  token = typeof value === 'string' ? value : '';
}

export function getSessionToken() {
  return token;
}

// Headers for any call to our API (RTK Query and plain fetch downloads).
export function applyAuthHeaders(headers) {
  headers.set('x-requested-with', 'StockFlow');
  if (token) headers.set('x-access-token', token);
  return headers;
}
