// The shared provider HTTP client: every connector relies on it turning
// provider answers into the right kind of error (retry later, fix
// credentials, or give up), so each case is checked against a real server.

const http = require('http');
const { request, providerMessage, retryAfterMs } = require('../../backend/src/integrations/core/http');
const registry = require('../../backend/src/integrations/core/registry');

let server;
let base;
const routes = {};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const handler = routes[new URL(req.url, 'http://x').pathname];
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => (handler ? handler(req, res, body) : res.writeHead(404).end()));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((r) => server.close(r)));

const json = (res, status, obj, headers = {}) => res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(obj));

describe('integrations/core/http', () => {
  test('sends JSON and query strings, parses JSON answers', async () => {
    routes['/echo'] = (req, res, body) => json(res, 200, { method: req.method, url: req.url, body: JSON.parse(body), type: req.headers['content-type'] });
    const out = await request({ method: 'POST', url: `${base}/echo`, query: { a: 1, b: ['x', 'y'], skip: undefined }, json: { hello: 'world' } });
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ method: 'POST', url: '/echo?a=1&b=x%2Cy', body: { hello: 'world' }, type: 'application/json' });
  });

  test('401/403 are auth errors that are never retried', async () => {
    routes['/auth'] = (_req, res) => json(res, 401, { errors: '[API] Invalid API key or access token' });
    await expect(request({ url: `${base}/auth`, label: 'Shopify' })).rejects.toMatchObject({
      code: 'PROVIDER_AUTH', auth: true, retryable: false, permanent: true, status: 502,
      message: expect.stringContaining('Invalid API key'),
    });
  });

  test('429 is retryable and keeps the Retry-After wait', async () => {
    routes['/slow'] = (_req, res) => json(res, 429, { message: 'Throttled' }, { 'retry-after': '7' });
    await expect(request({ url: `${base}/slow` })).rejects.toMatchObject({ code: 'PROVIDER_RATE_LIMIT', retryable: true, retryAfterMs: 7000 });
  });

  test('5xx is retryable; other 4xx are permanent with the provider message', async () => {
    routes['/down'] = (_req, res) => res.writeHead(503).end('Service Unavailable');
    routes['/bad'] = (_req, res) => json(res, 422, { errors: [{ message: 'SKU must be unique' }] });
    await expect(request({ url: `${base}/down` })).rejects.toMatchObject({ code: 'PROVIDER_ERROR', retryable: true });
    await expect(request({ url: `${base}/bad` })).rejects.toMatchObject({ code: 'PROVIDER_REJECTED', retryable: false, message: expect.stringContaining('SKU must be unique') });
  });

  test('timeouts and unreachable hosts are retryable', async () => {
    routes['/hang'] = () => {};
    await expect(request({ url: `${base}/hang`, timeoutMs: 200 })).rejects.toMatchObject({ code: 'PROVIDER_TIMEOUT', retryable: true });
    await expect(request({ url: 'http://127.0.0.1:1/' })).rejects.toMatchObject({ code: 'PROVIDER_UNREACHABLE', retryable: true });
  });

  test('provider messages and Retry-After formats', () => {
    expect(providerMessage({ error: { message: 'A' } }, 'x')).toBe('A');
    expect(providerMessage({ error_description: 'B' }, 'x')).toBe('B');
    expect(providerMessage({ errors: [{ description: 'C' }] }, 'x')).toBe('C');
    expect(providerMessage(null, 'x')).toBe('x');
    // An outage page from a gateway is shown as its text, not its HTML.
    expect(providerMessage('<html><body><h1>503 Service Unavailable</h1>\nNo server is available to handle this request.\n</body></html>\n', 'x'))
      .toBe('503 Service Unavailable No server is available to handle this request.');
    expect(providerMessage('<html><head><style>p{}</style></head><body></body></html>', 'x')).toBe('x');
    expect(providerMessage('plain  text\n reply', 'x')).toBe('plain text reply');
    expect(retryAfterMs('2')).toBe(2000);
    expect(retryAfterMs(undefined)).toBeUndefined();
    expect(retryAfterMs(new Date(Date.now() + 60000).toUTCString())).toBeGreaterThan(50000);
  });
});

describe('integrations/core/registry', () => {
  test('refuses incomplete or unknown definitions', () => {
    expect(() => registry.register({ id: 'x', label: 'X' })).toThrow(/kind/);
    expect(() => registry.register({ id: 'x', label: 'X', kind: 'api', createClient() {}, capabilities: ['teleport'] })).toThrow(/unknown capabilities/);
    expect(() => registry.register({ id: 'x', label: 'X', kind: 'api' })).toThrow(/createClient/);
    expect(() => registry.get('nope')).toThrow(/no connector/);
  });

  test('describe() leaves functions out and fills defaults', () => {
    const def = registry.register({ id: 'unit-test', label: 'Unit', kind: 'api', createClient() {}, credentialFields: [{ key: 'k', label: 'Key' }] });
    const d = registry.describe(def);
    expect(d.createClient).toBeUndefined();
    expect(d).toMatchObject({ modes: ['simulated'], capabilities: [], credentialFields: [{ key: 'k', label: 'Key', secret: true, requiredIn: [] }] });
  });
});
