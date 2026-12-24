import assert from 'node:assert/strict';
import { test } from 'node:test';
import { currentOrg } from '../src/web/sessions.ts';
import { token } from './helpers.ts';
import { post } from './quality-fixtures.ts';
import { cookieValue, perOrg, setup, signIn } from './web-fixtures.ts';

/** One browser of a person with these roles: its pages and its forms (the form token comes from the store). */
async function browser(roles: Record<string, string[]>, s = setup({ accessToken: token({ organization: perOrg(roles) }) })) {
  const before = new Set(s.sessions.sessions.keys());
  const cookie = (await signIn(s)).cookie!;
  const idHash = [...s.sessions.sessions.keys()].find((k) => !before.has(k))!;
  const session = () => s.sessions.sessions.get(idHash)!;
  return {
    s, idHash, session,
    page: (url: string) => s.app.inject({ url, headers: { cookie: `dq_session=${cookie}` } }),
    form: (url: string, fields: Record<string, string>, origin?: string) => post(s.app, cookie, url, { csrf: session().csrf, ...fields }, origin),
    raw: (url: string, fields: Record<string, string>) => post(s.app, cookie, url, fields),
  };
}
const TWO = { globex: ['viewer'], acme: ['editor'] };

test('a person works in one organization at a time: the first by name after signing in, another after the switch, with the role held there', async () => {
  const b = await browser(TWO);
  assert.equal((await b.page('/')).headers.location, '/o/acme');
  const acme = (await b.page('/o/acme')).body;
  assert.match(acme, /dis-sidebar__user-role">Editor</);
  assert.match(acme, /action="\/o\/acme\/projects"/);

  const res = await b.form('/organization', { organization: 'globex' });
  assert.equal(res.statusCode, 303);
  assert.equal(res.headers.location, '/o/globex');
  assert.equal(cookieValue(res, 'dq_session'), undefined, 'the session stays');
  assert.equal((await b.page('/')).headers.location, '/o/globex', 'the choice lasts');
  const globex = await b.page('/o/globex');
  assert.equal(globex.statusCode, 200);
  assert.match(globex.body, /dis-sidebar__user-role">Viewer</);
  assert.equal((await b.form('/o/globex/projects', { name: 'X', slug: 'x' })).statusCode, 403, 'a viewer there, though an editor of acme');
  assert.deepEqual(b.s.askedApps.map((a) => a.split(' ')[0]), ['acme', 'globex'], "the suite's menu is the current organization's");
});

test('a page of another of their organizations offers the switch and says nothing of the project; after it the link opens', async () => {
  const b = await browser(TWO);
  await b.s.store.createProject({ organization: 'globex', slug: 'shop', name: 'Secret shop', createdBy: 'Jan' }, new Date());
  const there = await b.page('/o/globex/p/shop?env=staging&page=1');
  const missing = await b.page('/o/globex/p/nope?env=staging&page=1');
  assert.equal(there.statusCode, 409);
  assert.match(there.body, /You are working in <strong>acme<\/strong>/);
  assert.match(there.body, /<button[^>]*>Switch to globex<\/button>/);
  assert.doesNotMatch(there.body, /Secret shop/);
  assert.equal(missing.statusCode, 409);
  assert.equal(there.body.replaceAll('/p/shop', '/p/nope'), missing.body, 'the same page whether the project exists or not');

  const next = /name="next" value="([^"]+)"/.exec(there.body)![1]!.replaceAll('&amp;', '&');
  const res = await b.form('/organization', { organization: 'globex', next });
  assert.equal(res.headers.location, '/o/globex/p/shop?env=staging&page=1');
  assert.match((await b.page(res.headers.location as string)).body, /Secret shop/);
});

test('two tabs: a form of the organization left behind changes nothing', async () => {
  const b = await browser({ acme: ['admin'], globex: ['admin'] });
  await b.form('/o/acme/projects', { name: 'Shop', slug: 'shop' });
  await b.form('/organization', { organization: 'globex' });
  for (const [path, fields] of [['/o/acme/projects', { name: 'X', slug: 'x' }], ['/o/acme/p/shop/delete', { confirm: 'Shop' }], ['/o/acme/p/shop/tokens', { label: 'CI', days: '30' }]] as const) {
    const res = await b.form(path, fields);
    assert.equal(res.statusCode, 409, path);
    assert.match(res.body, /Nothing was changed/);
    assert.doesNotMatch(res.body, /name="next"/, 'a form is not sent again by itself');
  }
  assert.deepEqual((await b.s.store.projects('acme')).map((p) => p.slug), ['shop']);
  assert.equal((await b.s.store.projects('globex')).length, 0);
});

test('two browsers of one person each keep their own organization', async () => {
  const one = await browser(TWO);
  const two = await browser(TWO, one.s);
  await one.form('/organization', { organization: 'globex' });
  assert.equal((await one.page('/')).headers.location, '/o/globex');
  assert.equal((await two.page('/')).headers.location, '/o/acme');
});

test("only one's own organizations can be chosen, from this origin and with the form token", async () => {
  const b = await browser({ ...TWO, initech: [] });
  for (const organization of ['initech', 'umbrella', '', '__proto__', 'constructor']) {
    const res = await b.form('/organization', { organization });
    assert.equal(res.statusCode, 404, organization);
    assert.match(res.body, /No such organization/);
  }
  assert.equal((await b.page('/o/initech')).statusCode, 404, 'no role there: as if it did not exist');
  assert.equal((await b.form('/organization', { organization: 'globex' }, 'https://evil.example')).statusCode, 403);
  assert.equal((await b.raw('/organization', { organization: 'globex' })).statusCode, 403);
  assert.equal(currentOrg(b.session()), 'acme', 'nothing changed');
  const anon = await b.s.app.inject({ method: 'POST', url: '/organization', payload: 'organization=globex', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.deepEqual([anon.statusCode, anon.headers.location], [303, '/']);
});

test('after the switch only an address of the chosen organization is opened', async () => {
  const b = await browser(TWO);
  for (const next of ['https://evil.example/o/globex', '//evil.example/o/globex', '/\\evil.example/o/globex', '/o/globex/../../logout', '/o/globex/%2e%2e/%2e%2e/login', '/o/acme/p/shop', '/o/globexx', 'javascript:alert(1)', '/o/globex\r\nx: y', 'http://[']) {
    const res = await b.form('/organization', { organization: 'globex', next });
    assert.equal(res.statusCode, 303, next);
    const location = new URL(res.headers.location as string, 'https://quality.example.test');
    assert.equal(location.origin, 'https://quality.example.test', next);
    assert.match(location.pathname, /^\/o\/globex(\/|$)/, next);
  }
});

test('the switcher stands beside the suite menu and lists the organizations with the role in each; with one there is none', async () => {
  const two = (await (await browser({ ...TWO, initech: [] })).page('/o/acme')).body;
  const bar = two.slice(two.indexOf('<div class="dis-topbar__right">'), two.indexOf('</header>'));
  assert.match(bar, /<summary class="dis-ws" title="Switch organization">.*Organization: <\/span><span class="dq-org__name">acme</);
  assert.match(bar, /action="\/organization"/);
  assert.match(bar, /<button[^>]*name="organization" value="globex"[^>]*>.*globex.*Viewer.*<\/button>/s);
  assert.doesNotMatch(bar, /value="acme"/, 'the current one is marked, not offered');
  assert.ok(bar.indexOf('/organization') < bar.indexOf('DI Suite applications'));
  assert.doesNotMatch(two, /initech|<script|style=/);
  const sidebar = two.slice(two.indexOf('<aside'), two.indexOf('</aside>'));
  assert.match(sidebar, /<div class="dis-ws">/, 'the sidebar only names the organization');
  assert.doesNotMatch(sidebar, /globex/);

  const one = (await (await browser({ acme: ['admin'], initech: [] })).page('/o/acme')).body;
  assert.doesNotMatch(one, /\/organization|Switch organization/);
});

test('a session from before the choice was kept, or with a choice no longer among its roles, works in the first organization', async () => {
  const b = await browser(TWO);
  for (const organization of [null, 'initech', '__proto__']) {
    b.s.sessions.sessions.set(b.idHash, { ...b.session(), organization });
    assert.equal((await b.page('/')).headers.location, '/o/acme');
    assert.equal((await b.page('/o/acme')).statusCode, 200);
  }
});
