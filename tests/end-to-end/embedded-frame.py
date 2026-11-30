# Embedded-preview test: the app inside a frame on another site, with the
# browser refusing its session cookie (a server on the default
# SameSite=Strict, framed from 127.0.0.1). Sign-in and the rest of the app must
# still work through the in-memory token (frontend/src/services/sessionToken.js).
#
#   Start a server with demo data and FRAME_ANCESTORS="http:", then:
#   python3 tests/end-to-end/embedded-frame.py http://localhost:4000
#
# Prints PASS/FAIL per check and exits 1 if any fail.

import http.server
import sys
import threading

from playwright.sync_api import sync_playwright

APP = (sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:4000').rstrip('/')
failures = []


def check(name, ok, detail=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({detail})' if detail else ''))
    if not ok:
        failures.append(name)


PAGE = f'<html><body style="margin:0"><iframe id=f src="{APP}/login" style="width:1400px;height:900px;border:0"></iframe></body></html>'


class Parent(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.end_headers()
        self.wfile.write(PAGE.encode())

    def log_message(self, *args):
        pass


server = http.server.HTTPServer(('127.0.0.1', 0), Parent)
threading.Thread(target=server.serve_forever, daemon=True).start()

with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={'width': 1400, 'height': 900}, accept_downloads=True)
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(f'http://127.0.0.1:{server.server_address[1]}/')
    page.wait_for_timeout(3000)
    fr = page.frame_locator('#f')

    fr.locator('input[type=email]').fill('admin@stockflow.dev')
    fr.locator('input[type=password]').fill('Admin@123')
    fr.locator('input[type=password]').press('Enter')
    page.wait_for_timeout(4000)
    frame = next(f for f in page.frames if f.url.startswith(APP))
    check('sign-in opens the Dashboard', not frame.url.endswith('/login'), frame.url)
    check('the browser stored no session cookie (the case being tested)', 'sf_session' not in [c['name'] for c in ctx.cookies(APP)])

    for label in ['Inventory', 'Brands', 'Reports']:
        fr.locator('nav a', has_text=label).first.click()
        page.wait_for_timeout(2000)
        heading = fr.locator('main h1').first.inner_text()
        check(f'{label} opens', heading == label, heading)

    status = frame.evaluate("fetch('/api/brands', {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'}).then(r => r.status)")
    check('a request without the token is refused', status == 401, str(status))

    fr.locator('nav a', has_text='Stock import').first.click()
    page.wait_for_timeout(2000)
    try:
        with page.expect_download(timeout=8000) as download:
            fr.get_by_role('button', name='Template', exact=True).click()
        check('template download', download.value.suggested_filename == 'stockflow-stock-template.csv', download.value.suggested_filename)
    except Exception as e:  # noqa: BLE001
        check('template download', False, str(e)[:100])

    fr.locator('nav a', has_text='Brands').first.click()
    page.wait_for_timeout(1500)
    fr.get_by_role('button', name='New brand').first.click()
    page.wait_for_timeout(800)
    fr.get_by_label('Brand code').fill('EMB')
    fr.get_by_label('Brand name').fill('Embedded Brand')
    fr.get_by_role('button', name='Save', exact=True).click()
    page.wait_for_timeout(2500)
    check('saving a new brand works', fr.get_by_text('Embedded Brand').count() > 0)

    fr.locator('button[title="Sign out"]').click()
    page.wait_for_timeout(2500)
    check('sign out returns to Login', frame.url.endswith('/login'), frame.url)
    me = frame.evaluate("fetch('/api/auth/me').then(r => r.status)")
    check('signed out: /api/auth/me is 401', me == 401, str(me))
    check('no page errors', not errors, '; '.join(errors)[:200])
    browser.close()

print('\nall checks passed' if not failures else f'\n{len(failures)} failed')
sys.exit(1 if failures else 0)
