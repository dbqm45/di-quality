import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tokenBuckets } from '../src/quality/api.ts';
import { newUploadToken } from '../src/quality/model.ts';
import { agentToken, serviceToken, token as suiteToken } from './helpers.ts';
import { PUBLIC, perOrg, setup } from './web-fixtures.ts';
import { send, upload } from './quality-fixtures.ts';

/** A project `shop` of acme with one working upload token. */
async function withToken(over: { now?: () => number; expiresInMs?: number } = {}) {
  const s = setup({ now: over.now });
  const now = new Date(over.now ? over.now() : Date.now());
  const project = await s.store.createProject({ organization: 'acme', slug: 'shop', name: 'Shop', createdBy: 'Ola Nowak' }, now);
  const t = newUploadToken();
  const token = await s.store.createToken(project.id, { hash: t.hash, label: 'CI', createdBy: 'Ola Nowak', expiresAt: new Date(now.getTime() + (over.expiresInMs ?? 86_400_000)) }, now);
  return { ...s, project, token: t.value, tokenId: token.id };
}

test('a run sent with the project token is kept and answered with its address; sent again it replaces itself', async () => {
  const s = await withToken();
  const first = await send(s.app, s.token, upload());
  assert.equal(first.statusCode, 201);
  assert.deepEqual(first.json(), { url: `${PUBLIC}/o/acme/p/shop/e/ex-20261214-0001`, flaky: [] });
  assert.equal(first.headers['cache-control'], 'no-store');
  const again = await send(s.app, s.token, upload({ status: 'passed', cases: [{ id: 'login.ok', status: 'passed' }] }));
  assert.equal(again.statusCode, 200);
  assert.equal(s.store.executions.length, 1);
  const kept = s.store.executions[0]!;
  assert.equal(kept.record.status, 'passed');
  assert.deepEqual(kept.files.map((f) => f.name), ['results.json', 'report.html', 'junit.xml']);
  assert.equal(kept.criteria.length, 1);
  assert.equal((await send(s.app, s.token, upload({ id: 'ex-2' }))).statusCode, 201);
  const p = await s.store.project('acme', 'shop');
  assert.equal(p!.executions, 2);
  const [token] = await s.store.tokens(s.project.id);
  assert.ok(token!.lastUsedAt, 'the token shows when it was last used');
  const events = await s.store.events(s.project.id, 20);
  assert.deepEqual(events.slice(0, 2).map((e) => [e.kind, e.actor, e.subject]), [['execution_received', 'token CI', 'ex-2'], ['execution_received', 'token CI', 'ex-20261214-0001']]);
});

test('without a working token nothing is read: no header, another kind of token, unknown, revoked, expired', async () => {
  let clock = Date.parse('2026-12-14T12:00:00Z');
  const s = await withToken({ now: () => clock, expiresInMs: 60_000 });
  const none = await send(s.app, null, upload());
  assert.equal(none.statusCode, 401);
  assert.equal(none.headers['www-authenticate'], 'Bearer');
  assert.equal((await send(s.app, `shps_${'a'.repeat(43)}`, upload())).statusCode, 401);
  const unknown = await send(s.app, newUploadToken().value, upload());
  assert.equal(unknown.statusCode, 401);
  assert.match(unknown.json().error, /unknown, revoked or expired/);
  clock += 120_000;
  assert.equal((await send(s.app, s.token, upload())).statusCode, 401, 'expired');
  const s2 = await withToken();
  await s2.store.revokeToken(s2.project.id, s2.tokenId, 'Ola Nowak', new Date());
  assert.equal((await send(s2.app, s2.token, upload())).statusCode, 401, 'revoked');
  assert.equal(s.store.executions.length + s2.store.executions.length, 0);
});

test('the token is checked before the body is read: a large body without a token is a 401, not a parse', async () => {
  const s = await withToken();
  const res = await s.app.inject({ method: 'POST', url: '/api/v1/executions', payload: `{"results":"${'x'.repeat(2_000_000)}"}`, headers: { 'content-type': 'application/json' } });
  assert.equal(res.statusCode, 401);
});

test('the token decides the project: a run of another qa.yaml project is refused and names both', async () => {
  const s = await withToken();
  const res = await send(s.app, s.token, upload({ project: 'billing' }));
  assert.equal(res.statusCode, 422);
  assert.equal(res.json().error, 'the run belongs to project billing (qa.yaml), the token to project shop');
});

test('a body this service cannot read is refused with its reason; one over 20 MB with 413', async () => {
  const s = await withToken();
  const old = await send(s.app, s.token, { ...upload(), results: { ...upload().results, schema_version: 3 } });
  assert.equal(old.statusCode, 422);
  assert.match(old.json().error, /schema_version 3/);
  assert.equal((await send(s.app, s.token, { results: {} })).statusCode, 400);
  const big = await send(s.app, s.token, upload({}, { report_html: 'x'.repeat(21 * 1024 * 1024) }));
  assert.equal(big.statusCode, 413);
  assert.equal(s.store.executions.length, 0);
});

test('each token has a bucket: 60 at once, then one a second, with Retry-After', async () => {
  const clock = Date.parse('2026-12-14T12:00:00Z');
  const s = await withToken({ now: () => clock });
  const statuses: number[] = [];
  for (let i = 0; i < 61; i++) statuses.push((await send(s.app, s.token, { results: {} })).statusCode);
  assert.deepEqual([...new Set(statuses.slice(0, 60))], [400]);
  assert.equal(statuses[60], 429);
  const limited = await send(s.app, s.token, upload());
  assert.equal(limited.headers['retry-after'], '1');
  const b = tokenBuckets({ burst: 2, perSecond: 1 });
  assert.deepEqual([b.take('k', 0), b.take('k', 0), b.take('k', 0), b.take('k', 1000), b.take('other', 1000)], [0, 0, 1, 0, 0]);
});

/** A person's access token from `qa login` (client di-quality-cli) with DI Quality's roles per organization. */
const personToken = (orgs: Record<string, string[]>, claims: Record<string, unknown> = {}) =>
  suiteToken({ azp: 'di-quality-cli', name: 'Jan Kowalski', organization: perOrg(orgs), ...claims });

test("a person signed in with qa login sends a run to their organization's project: they are its started_by and its history's actor", async () => {
  const s = await withToken();
  const res = await send(s.app, personToken({ acme: ['editor'], globex: ['viewer'] }), upload({ id: 'ex-p1' }));
  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.json(), { url: `${PUBLIC}/o/acme/p/shop/e/ex-p1`, flaky: [] });
  const kept = s.store.executions.find((e) => e.record.id === 'ex-p1')!;
  assert.equal(kept.record.startedBy, 'Jan Kowalski', 'who signed in, not what the body says');
  assert.equal(kept.tokenId, null);
  const [event] = await s.store.events(s.project.id, 1);
  assert.deepEqual([event!.kind, event!.actor, event!.subject], ['execution_received', 'Jan Kowalski', 'ex-p1']);
  const [t] = await s.store.tokens(s.project.id);
  assert.equal(t!.lastUsedAt, null, "no upload token was used");
  assert.equal((await send(s.app, personToken({ acme: ['admin'] }), upload({ id: 'ex-p1' }))).statusCode, 200, 'an admin too; sent again it replaces itself');
});

test("qa login's token is refused for a viewer, an organization without the project, an agent, a service account, another client and a bad signature", async () => {
  const s = await withToken();
  const viewer = await send(s.app, personToken({ acme: ['viewer'] }), upload());
  assert.equal(viewer.statusCode, 403);
  assert.match(viewer.json().error, /not an editor or admin of DI Quality in any organization/);
  const elsewhere = await send(s.app, personToken({ globex: ['editor'] }), upload());
  assert.equal(elsewhere.statusCode, 404);
  assert.match(elsewhere.json().error, /the organization globex has no project shop/);
  assert.equal((await send(s.app, agentToken({ organization: perOrg({ acme: ['editor'] }) }), upload())).statusCode, 403);
  const service = await send(s.app, serviceToken('di-channels', { resource_access: { 'di-quality': { roles: ['editor'] } } }), upload());
  assert.equal(service.statusCode, 403);
  const other = await send(s.app, personToken({ acme: ['editor'] }, { azp: 'di-decision-mcp' }), upload());
  assert.equal(other.statusCode, 401, 'a token issued to another client');
  const forged = personToken({ acme: ['editor'] }).replace(/\.[^.]+$/, '.AAAA');
  const bad = await send(s.app, forged, upload());
  assert.equal(bad.statusCode, 401);
  assert.match(bad.json().error, /run qa login again/);
  const expired = await send(s.app, personToken({ acme: ['editor'] }, { exp: Math.floor(Date.now() / 1000) - 600 }), upload());
  assert.equal(expired.statusCode, 401);
  assert.equal(s.store.executions.length, 0);
});

test('a sign-in that makes the person an editor or admin in several organizations is refused: qa login --organization picks one', async () => {
  const s = await withToken();
  await s.store.createProject({ organization: 'globex', slug: 'shop', name: 'Shop', createdBy: 'Ola Nowak' }, new Date());
  const several = personToken({ acme: ['editor'], globex: ['admin'], initech: ['editor'] });
  const refused = await send(s.app, several, upload());
  assert.equal(refused.statusCode, 409);
  assert.match(refused.json().error, /in acme, globex, initech; a sign-in works in one: run qa login --organization <alias>/);
  const onlyOne = await send(s.app, personToken({ acme: ['editor'], initech: ['admin'] }), upload());
  assert.equal(onlyOne.statusCode, 409, 'even when the project is in one of them');
  assert.equal((await send(s.app, several, upload(), { 'x-quality-organization': 'globex' })).statusCode, 409, 'the old header chooses nothing');
  const globex = await send(s.app, personToken({ globex: ['admin'], acme: ['viewer'] }), upload());
  assert.equal(globex.statusCode, 201, 'one organization where the person sends runs; a viewer elsewhere does not count');
  assert.deepEqual(globex.json(), { url: `${PUBLIC}/o/globex/p/shop/e/ex-20261214-0001`, flaky: [] });
  const header = await send(s.app, personToken({ acme: ['editor'] }), upload({ id: 'ex-h' }), { 'x-quality-organization': 'globex' });
  assert.equal(header.statusCode, 201, 'a header naming another organization changes nothing');
  assert.deepEqual(header.json(), { url: `${PUBLIC}/o/acme/p/shop/e/ex-h`, flaky: [] });
  assert.equal(s.store.executions.length, 2);
});

test("each person has a bucket, apart from the project's tokens", async () => {
  const s = await withToken();
  const jan = personToken({ acme: ['editor'] });
  for (let i = 0; i < 60; i++) assert.notEqual((await send(s.app, jan, {})).statusCode, 429);
  const limited = await send(s.app, jan, upload());
  assert.equal(limited.statusCode, 429);
  assert.ok(Number(limited.headers['retry-after']) >= 1);
  assert.equal((await send(s.app, s.token, upload())).statusCode, 201, "the project's token has its own bucket");
  assert.equal((await send(s.app, personToken({ acme: ['editor'] }, { sub: '7c1d3a0f-2b8e-4d6a-9c5f-0e1f2a3b4c5d' }), upload({ id: 'ex-2' }))).statusCode, 201, 'so does another person');
});

test('the answer names the failed test cases earlier runs had already shown flaky (DV8, failures[].flaky)', async () => {
  let clock = Date.parse('2026-12-14T12:00:00Z');
  const s = await withToken({ now: () => clock });
  const run = (id: string, status: string) => send(s.app, s.token, upload({ id, cases: [{ id: 'login.ok', status, hash: 'h1' }, { id: 'cart.add', status: 'failed', hash: 'h2' }] }));
  assert.deepEqual((await run('ex-a', 'passed')).json().flaky, []);
  clock += 60_000;
  assert.deepEqual((await run('ex-b', 'failed')).json().flaky, [], 'the first failure after a pass: not known before this run');
  clock += 60_000;
  assert.deepEqual((await run('ex-c', 'failed')).json().flaky, ['login.ok'], 'passed and failed on the same commit and steps before');
  clock += 60_000;
  assert.deepEqual((await run('ex-d', 'passed')).json().flaky, [], 'only failed cases are named');
  const other = await send(s.app, s.token, upload({ id: 'ex-e', cases: [{ id: 'login.ok', status: 'failed', hash: 'h1-changed' }] }));
  assert.deepEqual(other.json().flaky, [], 'its steps changed');
  const kept = s.store.executions.find((e) => e.record.id === 'ex-c')!;
  assert.deepEqual(kept.cases.map((c) => [c.testCase, c.status, c.stepsHash]), [['login.ok', 'failed', 'h1'], ['cart.add', 'failed', 'h2']]);
});
