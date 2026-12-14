import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PAGE_CSP, REPORT_CSP } from '../src/web/routes.ts';
import { AUDIENCE, token } from './helpers.ts';
import { post, send, upload } from './quality-fixtures.ts';
import { PUBLIC, perOrg, setup, signIn } from './web-fixtures.ts';

/** Signed in with the given roles; the session's form token comes from the store, as the page would hold it. */
async function as(roles: Record<string, string[]>) {
  const s = setup({ accessToken: token({ organization: perOrg(roles) }) });
  const { cookie } = await signIn(s);
  const csrf = [...s.sessions.sessions.values()][0]!.csrf;
  const page = (url: string) => s.app.inject({ url, headers: { cookie: `dq_session=${cookie!}` } });
  return { ...s, cookie: cookie!, csrf, page, form: (url: string, fields: Record<string, string>, origin?: string) => post(s.app, cookie!, url, { csrf, ...fields }, origin) };
}

test('an editor creates a project from the form and lands on its page; the list then shows it', async () => {
  const s = await as({ acme: ['editor'] });
  const empty = await s.page('/o/acme');
  assert.match(empty.body, /No projects yet/);
  assert.match(empty.body, /action="\/o\/acme\/projects"/);
  const res = await s.form('/o/acme/projects', { name: 'Shop <web>', slug: 'shop' });
  assert.equal(res.statusCode, 303);
  assert.equal(res.headers.location, '/o/acme/p/shop');
  const list = await s.page('/o/acme');
  assert.match(list.body, /<a href="\/o\/acme\/p\/shop">Shop &lt;web&gt;<\/a>/);
  assert.doesNotMatch(list.body, /<web>/);
  const project = await s.page('/o/acme/p/shop');
  assert.equal(project.statusCode, 200);
  assert.equal(project.headers['content-security-policy'], PAGE_CSP);
  assert.match(project.body, /<title>Shop &lt;web&gt; · Projects · acme · DI Quality<\/title>/);
  assert.match(project.body, /<a href="\/o\/acme">Projects<\/a>/);
  assert.match(project.body, /created the project/);
  assert.doesNotMatch(project.body, /<script|style=/);
});

test('a refused project keeps what was typed and says why: a bad id, a taken one', async () => {
  const s = await as({ acme: ['admin'] });
  const bad = await s.form('/o/acme/projects', { name: 'Shop', slug: 'Shop Web' });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.body, /role="alert"/);
  assert.match(bad.body, /value="Shop Web"/);
  await s.form('/o/acme/projects', { name: 'Shop', slug: 'shop' });
  const taken = await s.form('/o/acme/projects', { name: 'Shop 2', slug: 'shop' });
  assert.equal(taken.statusCode, 409);
  assert.match(taken.body, /already has a project with the id shop/);
});

test('a viewer reads but changes nothing; a form from elsewhere or without its token is refused', async () => {
  const s = await as({ acme: ['viewer', 'editor'], globex: ['viewer'] });
  await s.form('/o/acme/projects', { name: 'Shop', slug: 'shop' });
  const viewer = await s.page('/o/globex');
  assert.doesNotMatch(viewer.body, /New project/);
  assert.match(viewer.body, /An editor or admin of globex creates the project/);
  assert.equal((await s.form('/o/globex/projects', { name: 'X', slug: 'x' })).statusCode, 403);
  assert.equal((await s.form('/o/acme/projects', { name: 'X', slug: 'x' }, 'https://evil.example')).statusCode, 403);
  assert.equal((await post(s.app, s.cookie, '/o/acme/projects', { csrf: 'wrong', name: 'X', slug: 'x' })).statusCode, 403);
  assert.equal((await s.store.projects('acme')).length, 1);
});

test("another organization's projects are not there: its pages and forms are 404", async () => {
  const s = await as({ acme: ['admin'] });
  await s.store.createProject({ organization: 'initech', slug: 'shop', name: 'Shop', createdBy: 'x' }, new Date());
  assert.equal((await s.page('/o/initech')).statusCode, 404);
  assert.equal((await s.page('/o/initech/p/shop')).statusCode, 404);
  assert.equal((await s.form('/o/initech/p/shop/tokens', { label: 'CI', days: '30' })).statusCode, 404);
  assert.equal((await s.page('/o/acme/p/shop')).statusCode, 404, 'the same id in another organization is another project');
  const anon = await s.app.inject({ method: 'POST', url: '/o/acme/projects', payload: 'name=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(anon.statusCode, 303);
  assert.equal(anon.headers.location, '/');
});

test('an upload token is shown once with the two settings, then works for qa and can be revoked', async () => {
  const s = await as({ acme: ['editor'] });
  await s.form('/o/acme/projects', { name: 'Shop', slug: 'shop' });
  const created = await s.form('/o/acme/p/shop/tokens', { label: 'GitHub Actions', days: '90' });
  assert.equal(created.statusCode, 201);
  assert.equal(created.headers['cache-control'], 'no-store');
  const value = /QA_QUALITY_TOKEN=(dqu_[A-Za-z0-9_-]{43})/.exec(created.body)?.[1];
  assert.ok(value, 'the token is on the page');
  assert.match(created.body, new RegExp(`QA_QUALITY_URL=${PUBLIC.replaceAll('.', '\\.')}`));
  assert.match(created.body, /shown only once/);
  const later = await s.page('/o/acme/p/shop');
  assert.ok(!later.body.includes(value), 'never shown again');
  assert.match(later.body, /GitHub Actions/);
  assert.match(later.body, /Working/);
  assert.equal((await send(s.app, value, upload())).statusCode, 201);
  const counted = await s.page('/o/acme/p/shop');
  assert.match(counted.body, /<span class="dis-stat__value">1<\/span>/);
  assert.match(counted.body, /token GitHub Actions sent the run/);
  const [t] = await s.store.tokens((await s.store.project('acme', 'shop'))!.id);
  const revoked = await s.form(`/o/acme/p/shop/tokens/${t!.id}/revoke`, {});
  assert.equal(revoked.statusCode, 303);
  assert.match((await s.page('/o/acme/p/shop')).body, /Revoked/);
  assert.equal((await send(s.app, value, upload())).statusCode, 401);
  assert.equal((await s.form(`/o/acme/p/shop/tokens/${t!.id}/revoke`, {})).statusCode, 404, 'already revoked');
});

test('token rules: a label, one of the lifetimes, at most ten working', async () => {
  const s = await as({ acme: ['editor'] });
  await s.form('/o/acme/projects', { name: 'Shop', slug: 'shop' });
  assert.equal((await s.form('/o/acme/p/shop/tokens', { label: '', days: '30' })).statusCode, 400);
  assert.equal((await s.form('/o/acme/p/shop/tokens', { label: 'CI', days: '3650' })).statusCode, 400);
  for (let i = 0; i < 10; i++) assert.equal((await s.form('/o/acme/p/shop/tokens', { label: `CI ${i}`, days: '30' })).statusCode, 201);
  const full = await s.form('/o/acme/p/shop/tokens', { label: 'one more', days: '30' });
  assert.equal(full.statusCode, 409);
  assert.match(full.body, /already has 10 working upload tokens/);
  assert.match(full.body, /Expires soon/, 'a 30-day token warns');
});

test('only an admin deletes a project, and only with its name typed back', async () => {
  const editor = await as({ acme: ['editor'] });
  await editor.form('/o/acme/projects', { name: 'Shop', slug: 'shop' });
  assert.doesNotMatch((await editor.page('/o/acme/p/shop')).body, /Delete project/);
  assert.equal((await editor.form('/o/acme/p/shop/delete', { confirm: 'Shop' })).statusCode, 403);
  const admin = await as({ acme: ['admin'] });
  await admin.form('/o/acme/projects', { name: 'Shop', slug: 'shop' });
  const wrong = await admin.form('/o/acme/p/shop/delete', { confirm: 'shop' });
  assert.equal(wrong.statusCode, 400);
  assert.match(wrong.body, /nothing was deleted/);
  const done = await admin.form('/o/acme/p/shop/delete', { confirm: 'Shop' });
  assert.equal(done.statusCode, 303);
  assert.equal(done.headers.location, '/o/acme');
  assert.equal(await admin.store.project('acme', 'shop'), null);
});

/** A project with a working token, as an editor would set it up. */
async function withToken(s: Awaited<ReturnType<typeof as>>, slug = 'shop') {
  await s.form('/o/acme/projects', { name: 'Shop', slug });
  const created = await s.form(`/o/acme/p/${slug}/tokens`, { label: 'CI', days: '90' });
  return /QA_QUALITY_TOKEN=(dqu_[A-Za-z0-9_-]{43})/.exec(created.body)![1]!;
}

test("a project's runs: newest first with outcome, counts and who started them; each leads to its page", async () => {
  const s = await as({ acme: ['viewer', 'editor'] });
  const t = await withToken(s);
  assert.match((await s.page('/o/acme/p/shop')).body, /No runs yet/);
  assert.equal((await send(s.app, t, upload({ id: 'ex-1', status: 'passed', cases: [{ id: 'a', status: 'passed' }] }))).statusCode, 201);
  const sent = await send(s.app, t, upload({ id: 'ex-2', finished: '2026-12-14T12:00:00Z' }));
  assert.equal(JSON.parse(sent.body).url, `${PUBLIC}/o/acme/p/shop/e/ex-2`, 'the address qa gets is the run page');
  const page = await s.page('/o/acme/p/shop');
  assert.equal(page.statusCode, 200);
  assert.ok(page.body.indexOf('/e/ex-2"') < page.body.indexOf('/e/ex-1"'), 'the later run first');
  assert.match(page.body, /<a href="\/o\/acme\/p\/shop\/e\/ex-2">Successful login<\/a>/);
  assert.match(page.body, /dis-pill--problem[^"]*">[\s\S]*?Failed/);
  assert.match(page.body, /dis-pill--ok[^"]*">[\s\S]*?Passed/);
  assert.match(page.body, /1 passed · 1 failed/);
  assert.match(page.body, /Ola Nowak/);
  assert.match(page.body, /CHG-12/);
  assert.doesNotMatch(page.body, /Older runs|Newer runs|name="env"/, 'one page, one environment: no pager, no filter');
  assert.doesNotMatch(page.body, /<script|style=/);
});

test('the runs come 50 to a page and can be narrowed to an environment; a bad query is a 400', async () => {
  const s = await as({ acme: ['editor'] });
  const t = await withToken(s);
  for (let i = 0; i < 51; i++) {
    const minute = String(i).padStart(2, '0');
    await send(s.app, t, upload({ id: `ex-${minute}`, environment: i === 0 ? 'prod' : 'qa', finished: `2026-12-14T10:${minute}:00Z` }));
  }
  const first = await s.page('/o/acme/p/shop');
  assert.equal(first.body.match(/\/o\/acme\/p\/shop\/e\/ex-/g)!.length, 50);
  assert.match(first.body, /<a [^>]*href="\/o\/acme\/p\/shop\?page=2">Older runs/);
  assert.doesNotMatch(first.body, /Newer runs/);
  assert.doesNotMatch(first.body, /\/e\/ex-00"/, 'the oldest is on the next page');
  const second = await s.page('/o/acme/p/shop?page=2');
  assert.match(second.body, /\/e\/ex-00"/);
  assert.match(second.body, /<a [^>]*href="\/o\/acme\/p\/shop">Newer runs/);
  assert.match(first.body, /<select[^>]*name="env"/);
  assert.match(first.body, /<option value="prod">prod<\/option>/);
  const prod = await s.page('/o/acme/p/shop?env=prod');
  assert.equal(prod.body.match(/\/o\/acme\/p\/shop\/e\/ex-/g)!.length, 1);
  assert.match(prod.body, /<option value="prod" selected>prod<\/option>/);
  const all = await s.page('/o/acme/p/shop?env=');
  assert.equal(all.body.match(/\/o\/acme\/p\/shop\/e\/ex-/g)!.length, 50, 'the filter\'s "All" sends an empty value');
  const none = await s.page('/o/acme/p/shop?env=stage');
  assert.equal(none.statusCode, 200);
  assert.match(none.body, /No runs in stage/);
  for (const q of ['page=0', 'page=abc', 'page=1001', 'env=QA%20x']) {
    assert.equal((await s.page(`/o/acme/p/shop?${q}`)).statusCode, 400, q);
  }
});

test("a run's page: its facts, its test cases with what failed, the criteria it covers, its files; escaped", async () => {
  const s = await as({ acme: ['viewer'] });
  const project = await s.store.createProject({ organization: 'acme', slug: 'shop', name: 'Shop', createdBy: 'x' }, new Date());
  const grant = { tokenId: 0, label: 'CI', project: { id: project.id, organization: 'acme', slug: 'shop' } };
  const { parseUpload } = await import('../src/quality/model.ts');
  const body = upload({ id: 'ex-1' }, { context: { repo: 'acme/shop', commit: 'abc1234', change: 'CHG-12', items: ['PAY-125'], started_by: { name: 'Ola <b>Nowak</b>', id: 's-1', kind: 'human' } } });
  body.results.source.scenario = 'Log in <img src=x>';
  const u = parseUpload(body);
  await s.store.saveExecution(grant, u.record, u.files, u.criteria, new Date());
  const page = await s.page('/o/acme/p/shop/e/ex-1');
  assert.equal(page.statusCode, 200);
  assert.equal(page.headers['content-security-policy'], PAGE_CSP);
  assert.match(page.body, /<h1[^>]*>Log in &lt;img src=x&gt;<\/h1>/);
  assert.doesNotMatch(page.body, /<img src=x>|<b>Nowak<\/b>|<b>200<\/b>|<script|style=/);
  assert.match(page.body, /Ola &lt;b&gt;Nowak&lt;\/b&gt;/);
  assert.match(page.body, /acme\/shop/);
  assert.doesNotMatch(page.body, /href="https?:/, 'repository and commit are text, never a link out');
  assert.match(page.body, /login\.wrong-password/);
  assert.match(page.body, /expected &lt;b&gt;200&lt;\/b&gt;/, 'the failure message');
  assert.match(page.body, /PAY-124/);
  assert.match(page.body, /AC-2/);
  assert.match(page.body, /<a [^>]*href="\/o\/acme\/p\/shop\/e\/ex-1\/report\.html"[^>]*>Open report/);
  assert.match(page.body, /href="\/o\/acme\/p\/shop\/e\/ex-1\/results\.json"/);
  assert.match(page.body, /href="\/o\/acme\/p\/shop\/e\/ex-1\/junit\.xml"/);
  assert.match(page.body, /lead nowhere/);
  assert.match(page.body, /<a href="\/o\/acme\/p\/shop">← All runs of Shop<\/a>/);
  const noTags = await s.page('/o/acme/p/shop/e/ex-1');
  assert.ok(noTags.body.includes('Acceptance criteria'));
  assert.equal((await s.page('/o/acme/p/shop/e/nope')).statusCode, 404);
  assert.equal((await s.page('/o/acme/p/shop/e/..%2Fx')).statusCode, 404);
});

test('the report is served as it came, sandboxed, with no cookie set; the files are downloads', async () => {
  const s = await as({ acme: ['viewer', 'editor'] });
  const t = await withToken(s);
  await send(s.app, t, upload({ id: 'ex-1' }, { junit_xml: undefined }));
  const report = await s.page('/o/acme/p/shop/e/ex-1/report.html');
  assert.equal(report.statusCode, 200);
  assert.equal(report.body, '<!doctype html><html><body><h1>Report</h1></body></html>');
  assert.match(String(report.headers['content-type']), /^text\/html/);
  assert.equal(report.headers['content-security-policy'], REPORT_CSP);
  assert.match(REPORT_CSP, /default-src 'none'/);
  assert.match(REPORT_CSP, /(^|; )sandbox($|;)/);
  assert.doesNotMatch(REPORT_CSP, /script-src|allow-/);
  assert.equal(report.headers['x-content-type-options'], 'nosniff');
  assert.equal(report.headers['set-cookie'], undefined);
  assert.equal(report.headers['content-disposition'], undefined, 'opened, not downloaded');
  const results = await s.page('/o/acme/p/shop/e/ex-1/results.json');
  assert.equal(results.statusCode, 200);
  assert.match(String(results.headers['content-type']), /^application\/json/);
  assert.equal(results.headers['content-disposition'], 'attachment; filename="ex-1-results.json"');
  assert.equal(JSON.parse(results.body).execution.id, 'ex-1');
  assert.equal(results.headers['set-cookie'], undefined);
  const junit = await s.page('/o/acme/p/shop/e/ex-1/junit.xml');
  assert.equal(junit.statusCode, 404);
  assert.match(junit.body, /This run has no junit\.xml/);
  assert.doesNotMatch((await s.page('/o/acme/p/shop/e/ex-1')).body, /junit\.xml"/, 'no link to a file the run does not have');
  const anon = await s.app.inject({ url: '/o/acme/p/shop/e/ex-1/report.html' });
  assert.equal(anon.statusCode, 302, 'only after signing in');
});

test("another organization's runs and reports are 404, even with the same project and run ids", async () => {
  const s = await as({ acme: ['admin'], globex: [] });
  const other = await s.store.createProject({ organization: 'globex', slug: 'shop', name: 'Shop', createdBy: 'x' }, new Date());
  const { parseUpload } = await import('../src/quality/model.ts');
  const u = parseUpload(upload({ id: 'ex-1' }));
  await s.store.saveExecution({ tokenId: 0, label: 'CI', project: { id: other.id, organization: 'globex', slug: 'shop' } }, u.record, u.files, u.criteria, new Date());
  for (const path of ['', '/e/ex-1', '/e/ex-1/report.html', '/e/ex-1/results.json', '/e/ex-1/junit.xml']) {
    assert.equal((await s.page(`/o/globex/p/shop${path}`)).statusCode, 404, `globex${path}`);
  }
  await s.form('/o/acme/projects', { name: 'Shop', slug: 'shop' });
  assert.equal((await s.page('/o/acme/p/shop/e/ex-1')).statusCode, 404, "acme's shop has no such run");
  assert.equal((await s.page('/o/acme/p/shop/e/ex-1/report.html')).statusCode, 404);
});
