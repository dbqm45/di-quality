import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PAGE_CSP, REPORT_CSP } from '../src/web/routes.ts';
import { AUDIENCE, ISSUER, token } from './helpers.ts';
import { post, send, upload } from './quality-fixtures.ts';
import { PUBLIC, perOrg, setup, signIn } from './web-fixtures.ts';
import type { DefinitionSource, StoryLookup } from '../src/quality/definition.ts';
import { open } from '../src/quality/sealed.ts';

/** Signed in with the given roles; the session's form token comes from the store, as the page would hold it. */
async function as(roles: Record<string, string[]>, over: { definition?: DefinitionSource; tokenKey?: Buffer | null } = {}) {
  const s = setup({ accessToken: token({ organization: perOrg(roles) }), ...over });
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

test('the empty list is a Get started guide: an editor creates the project in its first step, a viewer is told who does', async () => {
  const s = await as({ acme: ['editor'], globex: ['viewer'] });
  const editor = (await s.page('/o/acme')).body;
  assert.match(editor, /<h2 class="dis-frame__title">Get started<\/h2>/);
  const steps = [...editor.matchAll(/<li class="dq-step" data-step="(\w+)"><div class="dq-step__head"><h3 class="dq-step__title">([^<]+)<\/h3>/g)].map((m) => `${m[2]} ${m[1]}`);
  assert.deepEqual(steps, ['1. Create the project next', '2. Choose how runs get here todo', '3. Run qa test todo']);
  const first = editor.slice(editor.indexOf('data-step="next"'), editor.indexOf('data-step="todo"'));
  assert.match(first, /action="\/o\/acme\/projects"/, 'the form is in step 1');
  assert.doesNotMatch(editor, /New project<\/h2>/, 'no second form beside the guide');
  await s.form('/organization', { organization: 'globex' });
  const viewer = (await s.page('/o/globex')).body;
  assert.match(viewer, /Get started/);
  assert.doesNotMatch(viewer, /<form method="post" action="\/o\/globex\/projects"/);
});

test("a project without runs shows its own Get started: lines to copy for qa login and for CI name the project, the suite and this service; the first run ends it", async () => {
  const s = await as({ acme: ['editor'], globex: ['viewer'] });
  await s.form('/o/acme/projects', { name: 'Shop', slug: 'shop-web' });
  const state = (body: string) => [...body.matchAll(/<li class="dq-step" data-step="(\w+)"/g)].map((m) => m[1]);
  const before = (await s.page('/o/acme/p/shop-web')).body;
  assert.deepEqual(state(before), ['done', 'next', 'optional']);
  assert.doesNotMatch(before, /How runs get here/);
  assert.match(before, /<pre class="dq-code" tabindex="0" role="region" aria-label="qa.yaml"><code>project:\n  id: shop-web<\/code><\/pre>/);
  assert.match(before, /uv run qa init --id shop-web &lt;application folder&gt;/);
  const esc = (t: string) => t.replace(/[.]/g, '\\.');
  assert.match(before, new RegExp(`export QA_SUITE_ISSUER=${esc(ISSUER)}\nexport QA_QUALITY_URL=${esc(PUBLIC)}\nuv run qa login\nuv run qa test -c &lt;application folder&gt;/qa\\.yaml`));
  assert.doesNotMatch(before, /QA_QUALITY_TOKEN=&lt;/, 'the laptop needs no token');
  assert.match(before, /sign in to this one with <code>uv run qa login --organization acme<\/code>/);
  assert.doesNotMatch(before, /QA_QUALITY_ORG/);
  assert.match(before, /- uses: dbqm45\/qa-platform\/.github\/actions\/qa-test@v0\.2\.4\n  with:\n    quality-url: \$\{\{ vars\.QA_QUALITY_URL \}\}\n    quality-token: \$\{\{ secrets\.QA_QUALITY_TOKEN \}\}/);
  assert.match(before, /Make one in <a href="#upload-tokens">Upload tokens<\/a> below/);
  assert.match(before, /<section class="dis-frame" id="upload-tokens">/);
  assert.match(before, /@PAY-124:AC-1/);

  const created = (await s.form('/o/acme/p/shop-web/tokens', { label: 'CI', days: '90' })).body;
  const token = /QA_QUALITY_TOKEN=(dqu_[A-Za-z0-9_-]{43})/.exec(created)![1]!;
  const guide = created.slice(created.indexOf('Get started'), created.indexOf('id="upload-tokens"'));
  assert.match(guide, /The project has a working token/);
  assert.doesNotMatch(guide, new RegExp(token), 'the guide never repeats the token');

  assert.equal((await send(s.app, token, upload({ id: 'ex-1', project: 'shop-web' }))).statusCode, 201);
  const after = (await s.page('/o/acme/p/shop-web')).body;
  assert.doesNotMatch(after, /Get started|dq-step/);
  assert.match(after, /How runs get here/);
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
  await s.form('/organization', { organization: 'globex' });
  const viewer = await s.page('/o/globex');
  assert.doesNotMatch(viewer.body, /New project/);
  assert.match(viewer.body, /An editor or admin of globex creates the project/);
  assert.equal((await s.form('/o/globex/projects', { name: 'X', slug: 'x' })).statusCode, 403);
  await s.form('/organization', { organization: 'acme' });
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
  await s.store.saveExecution(grant, u.record, u.files, u.criteria, u.cases, new Date());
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
  await s.store.saveExecution({ tokenId: 0, label: 'CI', project: { id: other.id, organization: 'globex', slug: 'shop' } }, u.record, u.files, u.criteria, u.cases, new Date());
  for (const path of ['', '/e/ex-1', '/e/ex-1/report.html', '/e/ex-1/results.json', '/e/ex-1/junit.xml']) {
    assert.equal((await s.page(`/o/globex/p/shop${path}`)).statusCode, 404, `globex${path}`);
  }
  await s.form('/o/acme/projects', { name: 'Shop', slug: 'shop' });
  assert.equal((await s.page('/o/acme/p/shop/e/ex-1')).statusCode, 404, "acme's shop has no such run");
  assert.equal((await s.page('/o/acme/p/shop/e/ex-1/report.html')).statusCode, 404);
});

/** A DI Definition that answers from a table by organization, workspace and key, and notes what it was asked. */
function fakeDefinition(table: Record<string, StoryLookup>) {
  const asked: string[] = [];
  const forgot: string[] = [];
  const definition: DefinitionSource = {
    story: async (organization, workspace, key) => {
      asked.push(`${organization} ${workspace} ${key}`);
      return table[`${organization} ${workspace} ${key}`] ?? { state: 'unknown' };
    },
    forget: (organization) => void forgot.push(organization),
  };
  return { definition, asked, forgot };
}

const PAY_124: StoryLookup = {
  state: 'found',
  story: {
    key: 'PAY-124', type: 'story', title: 'Delete saved <card>', url: 'https://definition.example.test/#/item/PAY-124',
    criteria: [{ id: 'AC-1', text: 'The user can delete a saved card' }, { id: 'AC-2', text: 'The card <b>disappears</b>' }],
  },
};

test("a project lists the stories its runs name; a story's page shows DI Definition's criteria and each one's newest result per environment", async () => {
  const d = fakeDefinition({ 'acme default PAY-124': PAY_124 });
  const s = await as({ acme: ['editor'] }, d);
  const t = await withToken(s);
  await send(s.app, t, upload({ id: 'ex-1', finished: '2026-12-13T10:00:00Z', tags: ['PAY-124:AC-2'], cases: [{ id: 'a', status: 'passed' }] }));
  await send(s.app, t, upload({ id: 'ex-2', finished: '2026-12-14T10:00:00Z', tags: ['PAY-124:AC-2', 'PAY-124:AC-7'] }));
  await send(s.app, t, upload({ id: 'ex-3', environment: 'prod', finished: '2026-12-14T11:00:00Z', tags: ['PAY-124:AC-2'], cases: [{ id: 'a', status: 'passed' }, { id: 'b', status: 'cancelled' }] }));
  const project = await s.page('/o/acme/p/shop');
  assert.match(project.body, /<h2 class="dis-frame__title">Stories<\/h2>/);
  assert.match(project.body, /<a class="dis-mono" href="\/o\/acme\/p\/shop\/s\/PAY-124">PAY-124<\/a><\/td><td>3<\/td>/);
  assert.match(project.body, /href="\/o\/acme\/p\/shop\/s\/PAY-125"/, 'an item of the run context is a story too');
  assert.match(project.body, /Criteria and titles come from DI Definition, workspace <span class="dis-mono">default<\/span>/);

  const story = await s.page('/o/acme/p/shop/s/PAY-124');
  assert.equal(story.statusCode, 200);
  assert.equal(story.headers['content-security-policy'], PAGE_CSP);
  assert.deepEqual(d.asked, ['acme default PAY-124']);
  assert.match(story.body, /<h1 class="dis-h1 dq-break">Delete saved &lt;card&gt;<\/h1>/);
  assert.match(story.body, /<title>PAY-124 · Shop · Projects · acme · DI Quality<\/title>/);
  assert.match(story.body, /<a href="https:\/\/definition.example.test\/#\/item\/PAY-124" rel="noopener noreferrer">Open in DI Definition<\/a>/);
  assert.match(story.body, /The card &lt;b&gt;disappears&lt;\/b&gt;/);
  assert.doesNotMatch(story.body, /<b>disappears|<card>|<script|style=/);
  // Columns prod, qa; AC-1 has no test anywhere; AC-2 failed on qa in the newest run (ex-2), passed on prod (a cancelled case does not count).
  assert.match(story.body, /<th scope="col">Criterion<\/th><th scope="col">prod<\/th><th scope="col">qa<\/th>/);
  const row = (id: string) => new RegExp(`<tr><th scope="row" class="dq-rowhead"><span class="dis-mono">${id}</span>.*?</tr>`, 's').exec(story.body)?.[0] ?? '';
  assert.equal((row('AC-1').match(/No test/g) ?? []).length, 2);
  assert.match(row('AC-2'), /<td>.*Passed.*href="\/o\/acme\/p\/shop\/e\/ex-3".*1 passed<\/span><\/td><td>.*Failed.*href="\/o\/acme\/p\/shop\/e\/ex-2".*1 passed · 1 failed/s);
  assert.match(row('AC-7'), /Unknown criterion/);
  assert.match(row('AC-7'), /Failed/);
  assert.match(story.body, /Runs naming PAY-124/);
  assert.match(story.body, /href="\/o\/acme\/p\/shop\/e\/ex-1"/);

  // The run page's criteria lead to the story.
  assert.match((await s.page('/o/acme/p/shop/e/ex-2')).body, /<a class="dis-mono" href="\/o\/acme\/p\/shop\/s\/PAY-124">PAY-124<\/a>/);
});

test('without DI Definition, or when it fails or does not know the story, the page shows the tags\' results and says why', async () => {
  const run = async (s: Awaited<ReturnType<typeof as>>) => send(s.app, await withToken(s), upload({ id: 'ex-1', tags: ['PAY-124:AC-2'] }));
  const none = await as({ acme: ['viewer', 'editor'] });
  await run(none);
  const alone = await none.page('/o/acme/p/shop/s/PAY-124');
  assert.equal(alone.statusCode, 200);
  assert.match(alone.body, /Criteria from the tests only/);
  assert.match(alone.body, /<h1 class="dis-h1 dq-break">PAY-124<\/h1>/);
  assert.match(alone.body, /AC-2.*Failed/s);
  assert.doesNotMatch(alone.body, /Unknown criterion|Open in DI Definition/);
  assert.match((await none.page('/o/acme/p/shop')).body, /DI Definition is not connected to this service/);

  const down = await as({ acme: ['editor'] }, fakeDefinition({ 'acme default PAY-124': { state: 'unavailable', reason: 'DI Definition answered HTTP 502' } }));
  await run(down);
  const failing = await down.page('/o/acme/p/shop/s/PAY-124');
  assert.equal(failing.statusCode, 200);
  assert.match(failing.body, /DI Definition cannot be reached/);
  assert.doesNotMatch(failing.body, /HTTP 502/, 'the reason goes to the log, not the page');
  assert.match(failing.body, /AC-2.*Failed/s);

  const unknown = await as({ acme: ['editor'] }, fakeDefinition({}));
  await run(unknown);
  assert.match((await unknown.page('/o/acme/p/shop/s/PAY-124')).body, /Not found in DI Definition/);
  assert.equal((await unknown.page('/o/acme/p/shop/s/PAY-999')).statusCode, 404, 'a story nobody knows');
  assert.equal((await unknown.page('/o/acme/p/shop/s/pay-1')).statusCode, 404);
  assert.equal((await unknown.page('/o/acme/p/nope/s/PAY-124')).statusCode, 404);
});

test("a story DI Definition knows but no run names yet shows its criteria as No test", async () => {
  const s = await as({ acme: ['editor'] }, fakeDefinition({ 'acme default PAY-124': PAY_124 }));
  await withToken(s);
  const page = await s.page('/o/acme/p/shop/s/PAY-124');
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /AC-1.*No test.*AC-2.*No test/s);
  assert.match(page.body, /No run names this story/);
});

test("each organization asks DI Definition for its own stories; another organization's story is a 404", async () => {
  const d = fakeDefinition({ 'acme default PAY-124': PAY_124 });
  const s = await as({ acme: ['editor'], globex: ['editor'] }, d);
  const t = await withToken(s);
  await send(s.app, t, upload({ id: 'ex-1' }));
  await s.form('/organization', { organization: 'globex' });
  await s.form('/o/globex/projects', { name: 'Shop', slug: 'shop' });
  const globex = await s.page('/o/globex/p/shop/s/PAY-124');
  assert.equal(globex.statusCode, 404, "globex's project has no run naming it, and DI Definition does not know it there");
  assert.deepEqual(d.asked, ['globex default PAY-124']);
  const outsider = await as({ initech: ['admin'] }, d);
  assert.equal((await outsider.page('/o/acme/p/shop/s/PAY-124')).statusCode, 404);
});

test('an editor sets the DI Definition workspace; a viewer cannot, nor a form from elsewhere; a bad id is refused', async () => {
  const d = fakeDefinition({ 'acme payments PAY-124': PAY_124 });
  const s = await as({ acme: ['editor'], globex: ['viewer', 'editor'] }, d);
  const t = await withToken(s);
  await send(s.app, t, upload({ id: 'ex-1' }));
  assert.match((await s.page('/o/acme/p/shop')).body, /action="\/o\/acme\/p\/shop\/definition"/);
  const bad = await s.form('/o/acme/p/shop/definition', { workspace: 'Payments!' });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.body, /The DI Definition workspace is its id/);
  assert.equal((await s.form('/o/acme/p/shop/definition', { workspace: 'payments' }, 'https://evil.example')).statusCode, 403);
  const ok = await s.form('/o/acme/p/shop/definition', { workspace: 'payments' });
  assert.equal(ok.statusCode, 303);
  assert.equal(ok.headers.location, '/o/acme/p/shop');
  const project = await s.page('/o/acme/p/shop');
  assert.match(project.body, /value="payments"/);
  assert.match(project.body, /set the DI Definition workspace to <span class="dis-mono">payments<\/span>/);
  assert.match((await s.page('/o/acme/p/shop/s/PAY-124')).body, /Delete saved &lt;card&gt;/);
  assert.deepEqual(d.asked, ['acme payments PAY-124']);

  const viewer = await as({ acme: ['viewer'] }, d);
  await viewer.store.createProject({ organization: 'acme', slug: 'shop', name: 'Shop', createdBy: 'Ola' }, new Date());
  assert.doesNotMatch((await viewer.page('/o/acme/p/shop')).body, /\/definition"/);
  assert.equal((await viewer.form('/o/acme/p/shop/definition', { workspace: 'other' })).statusCode, 403);
  assert.equal((await viewer.store.project('acme', 'shop'))!.definitionWorkspace, 'default');
});

const KEY = Buffer.alloc(32, 3);
const ORG_TOKEN = `dit_${'b'.repeat(43)}`;

test("an admin stores the organization's DI Definition criteria token: sealed, never shown again, replaced and removed", async () => {
  const d = fakeDefinition({});
  const s = await as({ acme: ['admin'] }, { ...d, tokenKey: KEY });
  const before = await s.page('/o/acme');
  assert.match(before.body, /<h2 class="dis-frame__title">DI Definition criteria token<\/h2>/);
  assert.match(before.body, /No token/);
  assert.match(before.body, /action="\/o\/acme\/definition-token"[^>]*>.*name="token" type="password"/s);
  assert.doesNotMatch(before.body, /Remove token/);

  for (const bad of ['', 'abc', `dit_${'b'.repeat(10)}`, `dit_${'b'.repeat(43)}<`, `qit_${'b'.repeat(43)}`]) {
    const res = await s.form('/o/acme/definition-token', { token: bad });
    assert.equal(res.statusCode, 400, bad);
    assert.match(res.body, /That is not a DI Definition organization token/);
  }
  assert.equal(await s.store.definitionToken('acme'), null);
  assert.equal((await s.form('/o/acme/definition-token', { token: ORG_TOKEN }, 'https://evil.example')).statusCode, 403);

  const ok = await s.form('/o/acme/definition-token', { token: ` ${ORG_TOKEN} ` });
  assert.deepEqual([ok.statusCode, ok.headers.location], [303, '/o/acme#definition']);
  const stored = (await s.store.definitionToken('acme'))!;
  assert.ok(!stored.sealed.includes(ORG_TOKEN));
  assert.equal(open(KEY, 'acme', stored.sealed), ORG_TOKEN);
  assert.deepEqual(d.forgot, ['acme']);
  const after = await s.page('/o/acme');
  assert.match(after.body, /Token stored/);
  assert.match(after.body, /Replace token/);
  assert.match(after.body, /Remove token/);
  assert.ok(!after.body.includes(ORG_TOKEN.slice(4)), 'the token is never shown');

  const other = `dit_${'c'.repeat(43)}`;
  assert.equal((await s.form('/o/acme/definition-token', { token: other })).statusCode, 303);
  assert.equal(open(KEY, 'acme', (await s.store.definitionToken('acme'))!.sealed), other);
  const removed = await s.form('/o/acme/definition-token/remove', {});
  assert.deepEqual([removed.statusCode, removed.headers.location], [303, '/o/acme#definition']);
  assert.equal(await s.store.definitionToken('acme'), null);
  assert.deepEqual(d.forgot, ['acme', 'acme', 'acme']);
});

test('only an admin stores or removes the token; others see its state; without the key or DI Definition nothing is stored', async () => {
  const d = fakeDefinition({});
  const editor = await as({ acme: ['editor'] }, { ...d, tokenKey: KEY });
  await editor.store.setDefinitionToken('acme', 'v1.x.y.z', 'Ola Admin', new Date('2026-12-20T10:00:00Z'));
  const page = await editor.page('/o/acme');
  assert.match(page.body, /Token stored/);
  assert.match(page.body, /Stored by Ola Admin/);
  assert.match(page.body, /An admin of DI Quality in acme stores the token/);
  assert.doesNotMatch(page.body, /definition-token"/);
  assert.equal((await editor.form('/o/acme/definition-token', { token: ORG_TOKEN })).statusCode, 403);
  assert.equal((await editor.form('/o/acme/definition-token/remove', {})).statusCode, 403);
  assert.equal((await editor.store.definitionToken('acme'))!.sealed, 'v1.x.y.z');

  const noKey = await as({ acme: ['admin'] }, d);
  assert.match((await noKey.page('/o/acme')).body, /has not set QUALITY_TOKEN_KEY/);
  const refused = await noKey.form('/o/acme/definition-token', { token: ORG_TOKEN });
  assert.equal(refused.statusCode, 409);
  assert.equal(await noKey.store.definitionToken('acme'), null);

  const none = await as({ acme: ['admin'] }, { tokenKey: KEY });
  assert.doesNotMatch((await none.page('/o/acme')).body, /DI Definition criteria token/);
  assert.equal((await none.form('/o/acme/definition-token', { token: ORG_TOKEN })).statusCode, 404);

  // Another of the person's organizations: the offer to switch first; one without a role: not there.
  const outsider = await as({ acme: ['admin'], globex: ['viewer'] }, { ...d, tokenKey: KEY });
  for (const path of ['/o/globex/definition-token', '/o/globex/definition-token/remove', '/o/initech/definition-token']) {
    assert.equal((await outsider.form(path, { token: ORG_TOKEN })).statusCode, path.includes('globex') ? 409 : 404, path);
  }
  assert.equal(await outsider.store.definitionToken('globex'), null);
});

test("a story whose organization's token DI Definition refused says so and leads to the organization's page", async () => {
  const d = fakeDefinition({ 'acme default PAY-124': { state: 'refused', reason: 'x' } });
  const s = await as({ acme: ['editor'] }, d);
  const t = await withToken(s);
  await send(s.app, t, upload({ id: 'ex-1' }));
  const story = await s.page('/o/acme/p/shop/s/PAY-124');
  assert.equal(story.statusCode, 200);
  assert.match(story.body, /DI Definition refused the organization's token/);
  assert.match(story.body, /href="\/o\/acme#definition"/);
});
