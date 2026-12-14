import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PAGE_CSP } from '../src/web/routes.ts';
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
