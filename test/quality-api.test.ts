import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tokenBuckets } from '../src/quality/api.ts';
import { newUploadToken } from '../src/quality/model.ts';
import { PUBLIC, setup } from './web-fixtures.ts';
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
  assert.deepEqual(first.json(), { url: `${PUBLIC}/o/acme/p/shop/e/ex-20261214-0001` });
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
