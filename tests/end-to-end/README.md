# tests/end-to-end

Browser checks that click through the real screens of a running server.
API-level end-to-end flows live in `tests/integration/business-scenario.test.js`
and run with `npm test`; this folder is for what only a browser can show.

| File | Checks |
|---|---|
| `smoke.py` | session cookie (HttpOnly, Strict, `/api`, not readable by scripts, no token in localStorage), five screens load, template download, CSRF block, sign-out, operator menu and redirects, owner console, no page errors |

Run it against a local or staging server **with demo data** (never production):

```bash
pip install playwright && python -m playwright install chromium
# terminal 1: a server with demo data, e.g. npm run dev:backend after npm run build
# (production mode also needs PLATFORM_ADMINS=owner@stockflow.dev)
# terminal 2:
BASE_URL=http://localhost:4000 python3 tests/end-to-end/smoke.py
```

For a server started with `SESSION_COOKIE_SAMESITE=none` add
`EXPECT_SAMESITE=None`.

It prints PASS/FAIL per check and exits 1 if any fail. Not part of `npm test`
because it needs a running server and a browser.

## embedded-frame.py

Signs in to the app shown inside a frame on another site, where the browser
throws the session cookie away (like a hosted preview panel). It then checks
screens, saving a brand, the template download and sign-out, all running on
the in-memory token. Start a server with `FRAME_ANCESTORS="http:"`, then run:

```bash
python3 tests/end-to-end/embedded-frame.py http://localhost:4000
```

Same output and exit code as the smoke test.

