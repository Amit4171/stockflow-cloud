// HTTP calls to provider APIs (Shopify, Amazon SP-API, Flipkart, WhatsApp
// Cloud API), with the behaviour every connector needs:
//
//   - a timeout on every call (a hung provider must not hang a job)
//   - 429 / 5xx / network errors -> retryable IntegrationError; when the
//     provider says how long to wait (Retry-After), that wait is kept
//   - 401 / 403 -> auth error: the connection is marked "error" and the job
//     stops retrying until someone fixes the credentials
//   - other 4xx -> permanent error with the provider's message
//
// Uses Node's built-in fetch; no HTTP library is added.

const { IntegrationError } = require('./errors');

const DEFAULT_TIMEOUT_MS = 20000;

function providerMessage(body, fallback) {
  if (!body) return fallback;
  if (typeof body === 'string') {
    // Gateways answer outages with an HTML page: keep its words, not the tags.
    const text = /^\s*</.test(body) ? body.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ') : body;
    return text.replace(/\s+/g, ' ').trim().slice(0, 300) || fallback;
  }
  const first = Array.isArray(body.errors) ? body.errors[0] : null;
  return String(
    body.error?.message || body.error_description || body.message
      || (typeof body.errors === 'string' ? body.errors : null)
      || first?.message || first?.description || (typeof body.error === 'string' ? body.error : null) || fallback,
  ).slice(0, 300);
}

function retryAfterMs(header) {
  if (!header) return undefined;
  const secs = Number(header);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

// request({ method, url, headers, query, json, body, timeoutMs, label })
// Returns { status, headers, body } where body is parsed JSON when the
// provider sent JSON, text otherwise.
async function request({ method = 'GET', url, headers = {}, query, json, body, timeoutMs = DEFAULT_TIMEOUT_MS, label = 'Provider' }) {
  const target = new URL(url);
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null && v !== '') target.searchParams.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  const init = { method, headers: { accept: 'application/json', ...headers }, signal: AbortSignal.timeout(timeoutMs) };
  if (json !== undefined) {
    init.body = JSON.stringify(json);
    init.headers['content-type'] = 'application/json';
  } else if (body !== undefined) {
    init.body = body;
  }

  let res;
  try {
    res = await fetch(target, init);
  } catch (err) {
    const timedOut = err.name === 'TimeoutError' || err.name === 'AbortError';
    throw new IntegrationError(
      timedOut ? `${label} did not answer within ${Math.round(timeoutMs / 1000)} seconds` : `Could not reach ${label}: ${err.cause?.code || err.message}`,
      { code: timedOut ? 'PROVIDER_TIMEOUT' : 'PROVIDER_UNREACHABLE', retryable: true },
    );
  }

  const text = await res.text();
  let parsed = text;
  if ((res.headers.get('content-type') || '').includes('json') && text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  if (res.ok) return { status: res.status, headers: res.headers, body: parsed };

  const message = providerMessage(parsed, `${label} answered ${res.status}`);
  if (res.status === 401 || res.status === 403) {
    throw new IntegrationError(`${label} refused the credentials (${res.status}): ${message}`, { code: 'PROVIDER_AUTH', auth: true, status: res.status });
  }
  if (res.status === 429) {
    throw new IntegrationError(`${label} asked us to slow down (429): ${message}`, { code: 'PROVIDER_RATE_LIMIT', retryable: true, status: 429, retryAfterMs: retryAfterMs(res.headers.get('retry-after')) });
  }
  if (res.status >= 500) {
    throw new IntegrationError(`${label} had a problem (${res.status}): ${message}`, { code: 'PROVIDER_ERROR', retryable: true, status: res.status });
  }
  throw new IntegrationError(`${label} rejected the request (${res.status}): ${message}`, { code: 'PROVIDER_REJECTED', retryable: false, status: res.status, details: typeof parsed === 'object' ? parsed : undefined });
}

module.exports = { request, providerMessage, retryAfterMs, DEFAULT_TIMEOUT_MS };
