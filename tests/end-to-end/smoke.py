#!/usr/bin/env python3
"""Browser smoke test for StockFlow Cloud (Stage 11).

Clicks through the real screens of a running server with demo data and checks
the things unit tests can't see: the HttpOnly session cookie, the CSRF block,
lazy-loaded pages, a file download, sign-out, role redirects and the owner
console.

Needs: pip install playwright && python -m playwright install chromium
Run against a server started with demo data and PLATFORM_ADMINS=owner@stockflow.dev:

    BASE_URL=http://localhost:4000 python3 tests/end-to-end/smoke.py

Exits 1 on the first failed check. Never point it at production: it signs in
with the demo logins.
"""
import os
import re
import sys

from playwright.sync_api import sync_playwright

BASE = os.environ.get('BASE_URL', 'http://localhost:4000').rstrip('/')
# Strict normally; None for a server started with SESSION_COOKIE_SAMESITE=none.
SAMESITE = os.environ.get('EXPECT_SAMESITE', 'Strict')
failures = []


def check(name, ok, detail=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({detail})' if detail else ''))
    if not ok:
        failures.append(name)


def login(page, email, password):
    page.goto(BASE + '/login')
    page.fill('input[type=email]', email)
    page.fill('input[type=password]', password)
    page.keyboard.press('Enter')
    page.wait_for_url(lambda url: '/login' not in url, timeout=15000)
    page.wait_for_timeout(1500)


with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={'width': 1440, 'height': 900})
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))

    # 1. Session cookie
    login(page, 'admin@stockflow.dev', 'Admin@123')
    cookie = next((c for c in ctx.cookies() if c['name'] == 'sf_session'), None)
    check('login sets sf_session', cookie is not None)
    if cookie:
        check(f'cookie is HttpOnly, {SAMESITE}, /api', cookie['httpOnly'] and cookie['sameSite'] == SAMESITE and cookie['path'] == '/api')
    check('page scripts cannot read the token', 'sf_session' not in page.evaluate('document.cookie'))
    saved = page.evaluate("localStorage.getItem('stockflow.session') || ''")
    check('no token in localStorage', '"token"' not in saved)

    # 2. Screens load (each is its own chunk)
    for path, heading in [('/inventory', 'Inventory'), ('/reports', 'Reports'), ('/billing', 'Plan & billing'),
                          ('/job-work', 'Job work'), ('/imports', 'Stock import')]:
        page.goto(BASE + path)
        h1 = page.locator('main h1').first
        h1.wait_for(timeout=15000)
        check(f'{path} opens', h1.inner_text().strip() == heading, h1.inner_text().strip())

    # 3. Download through the cookie
    page.goto(BASE + '/imports')
    with page.expect_download() as dl:
        page.get_by_role('button', name='Template').click()
    check('template download', dl.value.suggested_filename == 'stockflow-stock-template.csv', dl.value.suggested_filename)

    # 4. CSRF: a cookie-only write without the header is refused
    status = page.evaluate("""fetch('/api/units', {method: 'POST', headers: {'content-type': 'application/json'},
        body: JSON.stringify({code: 'Z9', name: 'forged'})}).then(r => r.status)""")
    check('cookie write without X-Requested-With is 403', status == 403, str(status))

    # 5. Sign out clears the session
    page.get_by_role('button', name=re.compile('sign out|log out', re.I)).first.click()
    page.wait_for_url(re.compile(r'.*/login'), timeout=10000)
    check('sign out removes the cookie', not any(c['name'] == 'sf_session' for c in ctx.cookies()))
    check('/auth/me is 401 after sign out', page.evaluate("fetch('/api/auth/me').then(r => r.status)") == 401)

    # 6. Operator: no admin screens, direct URLs redirect
    login(page, 'operator.u2@stockflow.dev', 'Operator@123')
    nav = page.locator('nav').inner_text()
    check('operator menu hides Stock import and Tally', 'Stock import' not in nav and 'Tally' not in nav)
    for path in ['/imports', '/integrations/tally']:
        page.goto(BASE + path)
        page.wait_for_timeout(1500)
        check(f'operator {path} redirects to Dashboard', page.url.rstrip('/') == BASE, page.url)

    # 7. Owner console
    owner = browser.new_context(viewport={'width': 1440, 'height': 900}).new_page()
    login(owner, 'owner@stockflow.dev', 'Owner@123')
    owner.goto(BASE + '/platform')
    h1 = owner.locator('main h1').first
    h1.wait_for(timeout=15000)
    check('owner console opens', 'Customers' in h1.inner_text(), h1.inner_text())

    check('no page errors', not errors, '; '.join(errors[:3]))
    browser.close()

print(f'\n{len(failures)} failed' if failures else '\nall checks passed')
sys.exit(1 if failures else 0)
