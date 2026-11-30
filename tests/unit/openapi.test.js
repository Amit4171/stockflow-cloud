// The API document at /api/docs must describe every route the server has,
// and nothing that no longer exists. Written in Stage 9 after a check found
// fifteen older routes missing from it.

require('../../backend/src/integrations');
const spec = require('../../backend/src/config/openapi');

// Each router and the prefix app.js mounts it under (relative to /api).
const ROUTERS = [
  ['', require('../../backend/src/routes')],
  ['/webhooks', require('../../backend/src/routes/webhooks')],
  ['/oauth', require('../../backend/src/routes/oauth')],
  ['/tally-bridge', require('../../backend/src/routes/tallyBridge')],
];
// Registered directly in app.js.
const APP_ROUTES = ['post /billing/webhook'];

function serverRoutes() {
  const out = new Set(APP_ROUTES);
  for (const [prefix, router] of ROUTERS) {
    for (const layer of router.stack) {
      if (!layer.route) continue;
      const path = `${prefix}${layer.route.path}`.replace(/:([A-Za-z]+)/g, '{$1}');
      for (const method of Object.keys(layer.route.methods)) out.add(`${method} ${path}`);
    }
  }
  return out;
}

const documented = () => new Set(Object.entries(spec.paths).flatMap(([path, ops]) => Object.keys(ops).map((m) => `${m} ${path}`)));

describe('OpenAPI document', () => {
  test('every route is documented', () => {
    const doc = documented();
    expect([...serverRoutes()].filter((r) => !doc.has(r))).toEqual([]);
  });

  test('nothing documented is missing from the server', () => {
    const routes = serverRoutes();
    expect([...documented()].filter((r) => !routes.has(r))).toEqual([]);
  });

  test('every operation has a tag and a summary', () => {
    for (const ops of Object.values(spec.paths)) {
      for (const op of Object.values(ops)) {
        expect(op.tags?.length).toBeGreaterThan(0);
        expect(op.summary).toBeTruthy();
      }
    }
  });
});
