// Session cookie attributes (security/sessionCookie.js), including the
// opt-in SameSite=None mode used only for an embedded preview.
const env = require('../../backend/src/config/env');
const sessionCookie = require('../../backend/src/security/sessionCookie');

function captured(fn) {
  const calls = [];
  const res = {
    cookie: (name, value, opts) => calls.push({ name, value, opts }),
    clearCookie: (name, opts) => calls.push({ name, opts, cleared: true }),
  };
  fn(res);
  return calls[0];
}

describe('session cookie options', () => {
  const saved = { sameSite: env.sessionCookieSameSite, appUrl: env.appUrl };
  afterEach(() => {
    env.sessionCookieSameSite = saved.sameSite;
    env.appUrl = saved.appUrl;
  });

  test('defaults to HttpOnly, SameSite=Strict, Path=/api, not partitioned', () => {
    expect(env.sessionCookieSameSite).toBe('strict');
    const { name, opts } = captured((res) => sessionCookie.set(res, 'token'));
    expect(name).toBe('sf_session');
    expect(opts).toMatchObject({ httpOnly: true, sameSite: 'strict', path: '/api' });
    expect(opts.partitioned).toBeUndefined();
  });

  test('Secure follows an https APP_URL in strict mode', () => {
    env.appUrl = 'https://app.example.in';
    expect(captured((res) => sessionCookie.set(res, 'token')).opts.secure).toBe(true);
    env.appUrl = 'http://localhost:4000';
    expect(captured((res) => sessionCookie.set(res, 'token')).opts.secure).toBe(false);
  });

  test('none mode is always Secure and Partitioned, and sign-out clears with the same attributes', () => {
    env.sessionCookieSameSite = 'none';
    env.appUrl = 'https://preview.example.dev';
    const set = captured((res) => sessionCookie.set(res, 'token')).opts;
    expect(set).toMatchObject({ httpOnly: true, sameSite: 'none', secure: true, partitioned: true, path: '/api' });
    const cleared = captured((res) => sessionCookie.clear(res));
    expect(cleared.cleared).toBe(true);
    expect(cleared.opts).toMatchObject({ sameSite: 'none', secure: true, partitioned: true, path: '/api' });
  });

  test('the CSRF header rule does not depend on the SameSite mode', () => {
    env.sessionCookieSameSite = 'none';
    expect(sessionCookie.csrfOk({ method: 'POST', headers: {} })).toBe(false);
    expect(sessionCookie.csrfOk({ method: 'POST', headers: { 'x-requested-with': 'StockFlow' } })).toBe(true);
    expect(sessionCookie.csrfOk({ method: 'GET', headers: {} })).toBe(true);
  });
});

describe('SESSION_COOKIE_SAMESITE validation at start-up', () => {
  const load = (vars) => {
    const before = { ...process.env };
    Object.assign(process.env, vars);
    try {
      let loaded;
      jest.isolateModules(() => { loaded = require('../../backend/src/config/env'); });
      return loaded;
    } finally {
      process.env = before;
    }
  };

  test('accepts none with an https APP_URL', () => {
    expect(load({ SESSION_COOKIE_SAMESITE: 'None', APP_URL: 'https://x.example.dev' }).sessionCookieSameSite).toBe('none');
  });
  test('rejects none without https', () => {
    expect(() => load({ SESSION_COOKIE_SAMESITE: 'none', APP_URL: 'http://localhost:4000' })).toThrow(/https APP_URL/);
  });
  test('rejects an unknown value', () => {
    expect(() => load({ SESSION_COOKIE_SAMESITE: 'loose' })).toThrow(/strict, lax or none/);
  });
});
