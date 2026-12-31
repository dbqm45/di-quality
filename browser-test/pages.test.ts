import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer, type AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { SESSION_COOKIE } from '../src/web/routes.ts';
import { newUploadToken, parseUpload } from '../src/quality/model.ts';
import { upload } from '../test/quality-fixtures.ts';
import { token } from '../test/helpers.ts';
import { perOrg, setup, signIn } from '../test/web-fixtures.ts';
import type { DefinitionSource, StoryLookup } from '../src/quality/definition.ts';

/** DI Definition knows PAY-124; PAY-125 is not found there, PAY-126 asks while it cannot be reached. */
const DEFINITION: Record<string, StoryLookup> = {
  'PAY-124': { state: 'found', story: { key: 'PAY-124', type: 'story', title: 'Delete a saved card from the wallet', url: 'https://definition.example.test/#/item/PAY-124', criteria: [
    { id: 'AC-1', text: 'The user can delete a saved card from the wallet page' },
    { id: 'AC-2', text: 'A deleted card disappears from every payment form at once' },
    { id: 'AC-3', text: 'Deleting the only saved card leaves the wallet empty without an error' },
  ] } },
  'PAY-126': { state: 'unavailable', reason: 'timeout' },
};
const definition: DefinitionSource = { story: async (_org, _ws, key) => DEFINITION[key] ?? { state: 'unknown' } };

/**
 * DI Quality's pages in Chromium: the real routes on 127.0.0.1 with the fakes of the unit tests, every page at a
 * desktop and a phone width. Each page must pass axe-core's WCAG 2.2 A and AA rules (contrast included), scroll only
 * vertically and log no console error (a CSP refusal is one). A screenshot of each lands in browser-test/screenshots/,
 * which CI keeps as an artifact.
 */

const SHOTS = new URL('./screenshots/', import.meta.url);
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const VIEWPORTS = { desktop: { width: 1360, height: 900 }, phone: { width: 390, height: 844 } } as const;

let browser: Browser;
let base = '';
let session = '';
/** Sessions of the same person working in their other organizations. */
const sessionIn: Record<string, string> = {};
const stop: (() => Promise<unknown>)[] = [];

before(async () => {
  mkdirSync(SHOTS, { recursive: true });
  // The forms check their origin, so the service must know the address the browser uses: a free port, chosen first.
  const port = await new Promise<number>((resolve) => { const srv = createServer().listen(0, '127.0.0.1', () => { const p = (srv.address() as AddressInfo).port; srv.close(() => resolve(p)); }); });
  const t = setup({ accessToken: token({ organization: perOrg({ acme: ['editor'], globex: ['viewer'], initech: [], umbrella: ['editor'], hooli: ['admin'] }) }), publicUrl: `http://127.0.0.1:${port}`, apps: { organization: 'acme', applications: [
    { app: 'di-admin', name: 'Admin Console', url: 'https://identity.example.test/admin', access: true },
    { app: 'di-release', name: 'DI Release', url: 'https://release.example.test/', access: true },
    { app: 'di-decision', name: 'DI Decision', url: 'https://decision.example.test/', access: true },
    { app: 'di-definition', name: 'DI Definition', url: 'https://definition.example.test/', access: false },
    { app: 'di-quality', name: 'DI Quality', url: 'https://quality.example.test/', access: true },
    { app: 'di-channels', name: 'DI Channels', url: null, access: true },
  ] }, definition, tokenKey: Buffer.alloc(32, 1) });
  session = `${SESSION_COOKIE}=${(await signIn(t)).cookie}`;
  for (const org of ['globex', 'umbrella', 'hooli']) {
    const { cookie } = await signIn(t);
    await t.sessions.choose(createHash('sha256').update(cookie!).digest('hex'), org);
    sessionIn[org] = `${SESSION_COOKIE}=${cookie}`;
  }
  // acme (editor) has a project with tokens and a run; globex (viewer) and umbrella (editor) have none.
  const now = new Date();
  const shop = await t.store.createProject({ organization: 'acme', slug: 'shop-web', name: 'Shop web', createdBy: 'Ola Nowak' }, now);
  const days = (n: number) => new Date(now.getTime() + n * 86_400_000);
  const ci = newUploadToken();
  await t.store.createToken(shop.id, { hash: ci.hash, label: 'GitHub Actions', createdBy: 'Ola Nowak', expiresAt: days(365) }, now);
  await t.store.createToken(shop.id, { hash: newUploadToken().hash, label: 'Laptop', createdBy: 'Ola Nowak', expiresAt: days(10) }, now);
  const old = await t.store.createToken(shop.id, { hash: newUploadToken().hash, label: 'Old CI', createdBy: 'Ola Nowak', expiresAt: days(90) }, now);
  await t.store.revokeToken(shop.id, old.id, 'Ola Nowak', now);
  const grant = (await t.store.tokenGrant(ci.hash, now))!;
  const u = parseUpload(upload({ project: 'shop-web' }));
  await t.store.saveExecution(grant, u.record, u.files, u.criteria, u.cases, now);
  // A second run in another environment, whose failure is one long word: the run page must wrap it.
  const long = upload({ id: 'ex-20261214-0002', project: 'shop-web', environment: 'prod', finished: '2026-12-14T12:00:00Z', tags: ['PAY-124:AC-1', 'PAY-124:AC-2', 'PAY-126:AC-1'] });
  long.results.results[1]!.failure!.message = `AssertionError:${'x'.repeat(400)}`;
  const v = parseUpload(long);
  await t.store.saveExecution(grant, v.record, v.files, v.criteria, v.cases, now);
  // Projects without runs show their Get started guide: one without a token, one with.
  await t.store.createProject({ organization: 'acme', slug: 'shop-api', name: 'Shop API', createdBy: 'Ola Nowak' }, now);
  const mobile = await t.store.createProject({ organization: 'acme', slug: 'shop-mobile', name: 'Shop mobile', createdBy: 'Ola Nowak' }, now);
  await t.store.createToken(mobile.id, { hash: newUploadToken().hash, label: 'CI', createdBy: 'Ola Nowak', expiresAt: days(90) }, now);
  // Test trust: five runs on one commit with a flaky case, two proposals (one ignored) and slow cases that never failed.
  const trust = await t.store.createProject({ organization: 'acme', slug: 'shop-trust', name: 'Shop trust', createdBy: 'Ola Nowak' }, now);
  const trustGrant = { project: { id: trust.id, organization: 'acme', slug: 'shop-trust' }, tokenId: null, person: 'Ola Nowak' };
  for (const [i, login] of ['passed', 'failed', 'passed', 'passed', 'passed'].entries()) {
    for (const environment of ['qa', 'prod']) {
      const r = parseUpload(upload({ id: `ex-trust-${environment}-${i + 1}`, project: 'shop-trust', environment, status: login, cases: [
        { id: 'checkout.pay-with-saved-card-and-a-rather-long-test-case-name', status: environment === 'qa' ? login : 'passed', hash: 'sha256:1f2e3d4c5b6a', classification: login === 'failed' && environment === 'qa' ? 'application_bug' : undefined, durationMs: 2100 },
        { id: 'checkout.pay-copy', status: 'passed', hash: 'sha256:1f2e3d4c5b6a', durationMs: 2000 },
        { id: 'wallet.late-step', status: 'cancelled', hash: 'sha256:aa', durationMs: 0 },
        { id: 'search.full-catalogue', status: 'passed', hash: 'sha256:bb', durationMs: 48_000 + i },
        { id: 'login.ok', status: environment === 'prod' && i === 1 ? 'error' : 'passed', hash: 'sha256:cc', classification: environment === 'prod' && i === 1 ? 'environment_error' : undefined, durationMs: 900 },
      ] }));
      await t.store.saveExecution(trustGrant, r.record, r.files, r.criteria, r.cases, new Date(now.getTime() - (10 - i) * 3_600_000));
    }
  }
  await t.store.ignoreProposal(trust.id, { kind: 'duplicate', subject: 'sha256:1f2e3d4c5b6a', reason: 'The copy checks a second card brand on purpose', ignoredBy: 'Ola Nowak' }, now);
  // hooli (admin) has stored its DI Definition criteria token: the organization page shows its state and the forms.
  await t.store.setDefinitionToken('hooli', 'v1.a.b.c', 'Ola Nowak', now);
  await t.app.listen({ host: '127.0.0.1', port });
  base = `http://127.0.0.1:${port}`;
  stop.push(() => t.app.close());
  browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  stop.push(() => browser.close());
});

after(async () => {
  for (const s of stop.reverse()) await s();
});

/** Opens a page, collecting console errors and the requests that failed. */
async function open(path: string, cookie: string | null, viewport: (typeof VIEWPORTS)[keyof typeof VIEWPORTS]): Promise<{ page: Page; errors: string[]; status: number }> {
  const context = await browser.newContext({ viewport, ...(cookie ? { extraHTTPHeaders: { cookie } } : {}) });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('requestfailed', (r) => errors.push(`${r.url()}: ${r.failure()?.errorText}`));
  const res = await page.goto(base + path, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  return { page, errors, status: res?.status() ?? 0 };
}

interface Violation { id: string; impact: string | null; help: string; nodes: { target: string[] }[] }

/** axe-core runs through the DevTools protocol, so the page's CSP (no script at all) stays as it is. */
async function axe(page: Page): Promise<Violation[]> {
  await page.evaluate(AXE);
  return page.evaluate(async () => {
    const run = (globalThis as unknown as { axe: { run: (ctx: Document, opts: unknown) => Promise<{ violations: Violation[] }> } }).axe.run;
    const r = await run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }, resultTypes: ['violations'] });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => ({ target: n.target })) }));
  });
}

const PAGES: { name: string; path: string; signedIn: boolean; org?: string; status?: number; open?: string }[] = [
  { name: 'sign-in', path: '/', signedIn: false },
  { name: 'projects', path: '/o/acme', signedIn: true },
  { name: 'projects-empty', path: '/o/globex', signedIn: true, org: 'globex' },
  { name: 'projects-empty-editor', path: '/o/umbrella', signedIn: true, org: 'umbrella' },
  { name: 'definition-token-admin', path: '/o/hooli', signedIn: true, org: 'hooli' },
  { name: 'project-new', path: '/o/acme/p/shop-api', signedIn: true },
  { name: 'project-new-token', path: '/o/acme/p/shop-mobile', signedIn: true },
  { name: 'project', path: '/o/acme/p/shop-web', signedIn: true },
  { name: 'project-prod', path: '/o/acme/p/shop-web?env=prod', signedIn: true },
  { name: 'run', path: '/o/acme/p/shop-web/e/ex-20261214-0001', signedIn: true },
  { name: 'run-long-failure', path: '/o/acme/p/shop-web/e/ex-20261214-0002', signedIn: true },
  { name: 'story', path: '/o/acme/p/shop-web/s/PAY-124', signedIn: true },
  { name: 'story-not-in-definition', path: '/o/acme/p/shop-web/s/PAY-125', signedIn: true },
  { name: 'story-definition-down', path: '/o/acme/p/shop-web/s/PAY-126', signedIn: true },
  { name: 'trust', path: '/o/acme/p/shop-trust/trust', signedIn: true },
  { name: 'test-case', path: '/o/acme/p/shop-trust/t/checkout.pay-with-saved-card-and-a-rather-long-test-case-name', signedIn: true },
  { name: 'test-case-steady', path: '/o/acme/p/shop-trust/t/search.full-catalogue', signedIn: true },
  { name: 'run-missing', path: '/o/acme/p/shop-web/e/ex-nope', signedIn: true, status: 404 },
  { name: 'app-switcher', path: '/o/acme', signedIn: true, open: '.dis-topbar summary[aria-label="DI Suite applications"]' },
  { name: 'organization-switcher', path: '/o/acme/p/shop-web', signedIn: true, open: '.dis-topbar .dq-org > summary' },
  { name: 'other-organization', path: '/o/globex/p/shop-web', signedIn: true, status: 409 },
  { name: 'refused', path: '/o/initech', signedIn: true, status: 404 },
];

for (const p of PAGES) {
  for (const [size, viewport] of Object.entries(VIEWPORTS)) {
    test(`${p.name} (${size}): WCAG 2.2 AA, no horizontal scrolling, no console error`, async () => {
      const { page, errors, status } = await open(p.path, p.signedIn ? (p.org ? sessionIn[p.org]! : session) : null, viewport);
      try {
        assert.equal(status, p.status ?? 200);
        if (p.open) await page.locator(p.open).click();
        await page.screenshot({ path: new URL(`${p.name}-${size}.png`, SHOTS).pathname, fullPage: true });
        // A refusal's own status is logged by Chromium as a failed load; anything else is an error.
        assert.deepEqual(errors.filter((e) => !(p.status && e.includes(`status of ${p.status}`))), []);
        const width = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
        assert.ok(width.scroll <= width.client, `the page scrolls sideways: ${width.scroll}px in ${width.client}px`);
        const violations = await axe(page);
        assert.deepEqual(violations.map((v) => `${v.id} (${v.impact}): ${v.help} — ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`), []);
      } finally {
        await page.context().close();
      }
    });
  }
}

test('a new upload token, shown once after the form: WCAG 2.2 AA at both widths, the token wraps', async () => {
  for (const [size, viewport] of Object.entries(VIEWPORTS)) {
    const { page, errors } = await open('/o/acme/p/shop-web', session, viewport);
    try {
      await page.locator('#label').fill(`Pipeline ${size}`);
      await page.locator('#days').selectOption('90');
      await page.getByRole('button', { name: 'Create token' }).click();
      await page.waitForLoadState('load');
      assert.match(await page.locator('.dq-secret').innerText(), /QA_QUALITY_TOKEN=dqu_/);
      await page.screenshot({ path: new URL(`token-created-${size}.png`, SHOTS).pathname, fullPage: true });
      const width = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
      assert.ok(width.scroll <= width.client, `the page scrolls sideways: ${width.scroll}px in ${width.client}px`);
      assert.deepEqual((await axe(page)).map((v) => `${v.id}: ${v.help}`), []);
      assert.deepEqual(errors, []);
    } finally {
      await page.context().close();
    }
  }
});

test('the organization is switched from the top bar, with the keyboard; one menu is open at a time', async () => {
  for (const viewport of Object.values(VIEWPORTS)) {
    // A real cookie: one given as a header, as open() does, is not sent again after a redirect.
    const context = await browser.newContext({ viewport });
    await context.addCookies([{ name: SESSION_COOKIE, value: sessionIn.umbrella!.split('=')[1]!, url: base }]);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(`${base}/o/umbrella`);
    try {
      const summary = page.locator('.dis-topbar .dq-org > summary');
      const choice = page.getByRole('button', { name: /acme/ });
      await summary.focus();
      await page.keyboard.press('Enter');
      assert.equal(await choice.isVisible(), true);
      await page.locator('.dis-topbar summary[aria-label="DI Suite applications"]').click();
      assert.equal(await choice.isVisible(), false, 'the other menu closes this one');
      await summary.focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await page.waitForURL(`${base}/o/acme`);
      // An address of the organization left behind leads back through its page.
      await page.goto(`${base}/o/umbrella`);
      await page.getByRole('button', { name: 'Switch to umbrella' }).click();
      await page.waitForURL(`${base}/o/umbrella`);
      assert.equal(await page.locator('.dis-ws__name').textContent(), 'umbrella');
      assert.deepEqual(errors.filter((e) => !e.includes('status of 409')), []);
    } finally {
      await page.context().close();
    }
  }
});

test('phone: the menu folds under the Menu button and opens with a click', async () => {
  const { page, errors } = await open('/o/acme', session, VIEWPORTS.phone);
  try {
    const projects = page.locator('.dis-sidebar a.dis-snav', { hasText: 'Projects' });
    const button = page.locator('label.dis-menu-button');
    assert.equal(await projects.isVisible(), false, 'folded at first');
    await button.click();
    assert.equal(await projects.isVisible(), true, 'open after a click');
    assert.deepEqual((await axe(page)).map((v) => v.id), []);
    assert.deepEqual(errors, []);
  } finally {
    await page.context().close();
  }
});

test('Open report leads to the report as it came, under its own policy, with nothing blocked', async () => {
  const { page, errors } = await open('/o/acme/p/shop-web/e/ex-20261214-0001', session, VIEWPORTS.desktop);
  try {
    await page.getByRole('link', { name: 'Open report' }).click();
    await page.waitForLoadState('load');
    assert.match(page.url(), /\/o\/acme\/p\/shop-web\/e\/ex-20261214-0001\/report\.html$/);
    assert.equal(await page.locator('h1').innerText(), 'Report');
    assert.deepEqual(errors, []);
  } finally {
    await page.context().close();
  }
});
