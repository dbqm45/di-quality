import assert from 'node:assert/strict';
import { test } from 'node:test';
import { storyCoverage, verdictOf } from '../src/quality/coverage.ts';
import { DEFINITION_CACHE_MS, DEFINITION_FAILURE_MS, definitionSource, parseStory } from '../src/quality/definition.ts';
import { SealError, open, seal } from '../src/quality/sealed.ts';
import { ISSUER } from './helpers.ts';

// A story's criteria from DI Definition (step Q4): the client with DI Quality's service token, its checks of the answer,
// its cache, and the pure rules of a criterion's result per environment.

const DEFINITION = 'https://definition.example.test';
const asked = { organization: 'acme', workspace: 'default', key: 'PAY-124' };
const answer = (over: Record<string, unknown> = {}) => ({
  ...asked, type: 'story', title: 'Delete saved card', url: `${DEFINITION}/#/item/PAY-124`,
  criteria: [{ id: 'AC-1', text: 'The user can delete a saved card' }, { id: 'AC-2', text: 'The card disappears' }], ...over,
});

function fake(answers: Array<{ status: number; body?: unknown } | 'down'>) {
  const calls: { url: string; auth?: string }[] = [];
  let tokens = 0;
  const fetchImpl = (async (url: string | URL, init: RequestInit = {}) => {
    const u = String(url);
    calls.push({ url: u, auth: (init.headers as Record<string, string> | undefined)?.authorization });
    assert.equal(init.redirect, 'error');
    if (u === `${ISSUER}/.well-known/openid-configuration`) return Response.json({ issuer: ISSUER, token_endpoint: `${ISSUER}/protocol/openid-connect/token` });
    if (u === `${ISSUER}/protocol/openid-connect/token`) {
      assert.match(String(init.body), /grant_type=client_credentials&client_id=di-quality&client_secret=dummy-secret/);
      return Response.json({ access_token: `t${++tokens}`, expires_in: 300 });
    }
    const next = answers.shift() ?? { status: 500 };
    if (next === 'down') throw new TypeError('fetch failed');
    return next.body === undefined ? new Response('', { status: next.status }) : Response.json(next.body, { status: next.status });
  }) as typeof fetch;
  const asks = () => calls.filter((c) => c.url.startsWith(DEFINITION));
  return { calls, asks, fetchImpl, tokens: () => tokens };
}

const source = (f: ReturnType<typeof fake>, now = () => 0, log?: (r: string) => void, organizationToken?: (o: string) => Promise<string | null>) =>
  definitionSource({ issuer: ISSUER, clientId: 'di-quality', clientSecret: 'dummy-secret', definitionUrl: DEFINITION }, { fetchImpl: f.fetchImpl, now, log, organizationToken });

const ORG_TOKEN = `dit_${'a'.repeat(43)}`;

test("asks DI Definition with DI Quality's service token for one story of one organization and workspace", async () => {
  const f = fake([{ status: 200, body: answer() }]);
  const got = await source(f).story('acme', 'default', 'PAY-124');
  assert.deepEqual(got, { state: 'found', story: { key: 'PAY-124', type: 'story', title: 'Delete saved card', url: `${DEFINITION}/#/item/PAY-124`, criteria: answer().criteria } });
  assert.deepEqual(f.asks(), [{ url: `${DEFINITION}/api/suite/criteria?organization=acme&workspace=default&key=PAY-124`, auth: 'Bearer t1' }]);
});

test('keeps an answer 5 minutes and a failure 1 minute, and never throws', async () => {
  let t = 0;
  const logs: string[] = [];
  const f = fake([{ status: 200, body: answer() }, 'down', { status: 404 }]);
  const s = source(f, () => t, (r) => logs.push(r));
  await s.story('acme', 'default', 'PAY-124');
  await s.story('acme', 'default', 'PAY-124');
  assert.equal(f.asks().length, 1);
  t += DEFINITION_CACHE_MS;
  assert.deepEqual(await s.story('acme', 'default', 'PAY-124'), { state: 'unavailable', reason: 'TypeError: DI Definition is not reachable' });
  t += DEFINITION_FAILURE_MS - 1;
  assert.equal((await s.story('acme', 'default', 'PAY-124')).state, 'unavailable');
  t += 1;
  assert.deepEqual(await s.story('acme', 'default', 'PAY-124'), { state: 'unknown' });
  assert.equal(f.asks().length, 3);
  assert.deepEqual(logs, ['TypeError: DI Definition is not reachable']);
});

test('another organization or workspace is asked on its own; a 404 is an unknown story', async () => {
  const f = fake([{ status: 404 }, { status: 200, body: answer({ organization: 'globex' }) }]);
  const s = source(f);
  assert.deepEqual(await s.story('acme', 'default', 'PAY-124'), { state: 'unknown' });
  assert.equal((await s.story('globex', 'default', 'PAY-124')).state, 'found');
  assert.deepEqual(f.asks().map((a) => new URL(a.url).searchParams.get('organization')), ['acme', 'globex']);
});

test('a refused token is renewed once; a 403 says the role is missing; bad values are not asked', async () => {
  const f = fake([{ status: 401 }, { status: 200, body: answer() }]);
  assert.equal((await source(f).story('acme', 'default', 'PAY-124')).state, 'found');
  assert.deepEqual(f.asks().map((a) => a.auth), ['Bearer t1', 'Bearer t2']);
  const refused = await source(fake([{ status: 403 }])).story('acme', 'default', 'PAY-124');
  assert.equal(refused.state, 'unavailable');
  assert.match((refused as { reason: string }).reason, /di-definition:items-reader/);
  const g = fake([]);
  for (const [o, w, k] of [['Acme', 'default', 'PAY-1'], ['acme', 'Default', 'PAY-1'], ['acme', 'default', 'pay-1'], ['acme', 'default', '../x']]) {
    assert.deepEqual(await source(g).story(o!, w!, k!), { state: 'unknown' });
  }
  assert.equal(g.calls.length, 0);
});

test("an organization with its own criteria token is asked with it, never with the service account; others keep the service account", async () => {
  const f = fake([{ status: 200, body: answer({ organization: 'globex' }) }, { status: 200, body: answer() }]);
  const s = source(f, () => 0, undefined, async (o) => (o === 'globex' ? ORG_TOKEN : null));
  assert.equal((await s.story('globex', 'default', 'PAY-124')).state, 'found');
  assert.equal(f.tokens(), 0, 'no service token was fetched for globex');
  assert.equal((await s.story('acme', 'default', 'PAY-124')).state, 'found');
  assert.deepEqual(f.asks().map((a) => a.auth), [`Bearer ${ORG_TOKEN}`, 'Bearer t1']);
});

test("a token DI Definition no longer takes (401) or refuses (403) is 'refused', kept a minute, logged without the token; forget drops the kept answers", async () => {
  let t = 0;
  const logs: string[] = [];
  const f = fake([{ status: 401 }, { status: 403 }, { status: 200, body: answer() }]);
  const s = source(f, () => t, (r) => logs.push(r), async () => ORG_TOKEN);
  const first = await s.story('acme', 'default', 'PAY-124');
  assert.equal(first.state, 'refused');
  assert.match((first as { reason: string }).reason, /no longer takes the organization's criteria token \(401\)/);
  assert.equal(f.asks().length, 1, 'no second try, no service account');
  t += DEFINITION_FAILURE_MS;
  assert.match(((await s.story('acme', 'default', 'PAY-124')) as { reason: string }).reason, /\(403\)/);
  s.forget!('acme');
  assert.equal((await s.story('acme', 'default', 'PAY-124')).state, 'found');
  assert.equal(f.asks().length, 3);
  assert.ok(!logs.join('').includes(ORG_TOKEN));
  assert.equal(logs.length, 2);
});

test("a stored token that does not open is 'unavailable' and its reason names the key, not the token", async () => {
  const s = source(fake([]), () => 0, undefined, async () => { throw new SealError('the stored token does not open with QUALITY_TOKEN_KEY'); });
  assert.deepEqual(await s.story('acme', 'default', 'PAY-124'), { state: 'unavailable', reason: 'the stored token does not open with QUALITY_TOKEN_KEY' });
});

test('a sealed token opens only with its key and organization; the sealed text does not hold it', () => {
  const key = Buffer.alloc(32, 7);
  const sealed = seal(key, 'acme', ORG_TOKEN);
  assert.match(sealed, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.ok(!sealed.includes(ORG_TOKEN.slice(4, 20)));
  assert.notEqual(seal(key, 'acme', ORG_TOKEN), sealed, 'a new nonce each time');
  assert.equal(open(key, 'acme', sealed), ORG_TOKEN);
  assert.throws(() => open(key, 'globex', sealed), SealError);
  assert.throws(() => open(Buffer.alloc(32, 8), 'acme', sealed), SealError);
  assert.throws(() => open(key, 'acme', 'v2.a.b.c'), SealError);
  // A changed byte of the tag or the text (not a changed character: base64's last one may carry unused bits).
  const parts = sealed.split('.');
  for (const i of [2, 3]) {
    const bytes = Buffer.from(parts[i]!, 'base64url');
    bytes[0] = bytes[0]! ^ 1;
    assert.throws(() => open(key, 'acme', parts.map((p, j) => (j === i ? bytes.toString('base64url') : p)).join('.')), SealError);
  }
});

test("an answer is checked against what was asked; a bad one is a failure, not the page's content", async () => {
  for (const bad of [
    answer({ organization: 'globex' }), answer({ workspace: 'other' }), answer({ key: 'PAY-1' }), answer({ title: '' }), answer({ title: 'x'.repeat(501) }),
    answer({ url: 'javascript:alert(1)' }), answer({ url: 'http://evil.example/x' }), answer({ criteria: [{ id: 'X-1', text: 'a' }] }),
    answer({ criteria: [{ id: 'AC-1', text: 'a' }, { id: 'AC-1', text: 'b' }] }), answer({ analysis: {} }), answer({ type: 'Story <b>' }), [],
  ]) {
    assert.throws(() => parseStory(bad, asked), JSON.stringify(bad).slice(0, 100));
  }
  const { url: _u, ...noUrl } = answer();
  assert.equal(parseStory(noUrl, asked).url, null);
  const s = await source(fake([{ status: 200, body: answer({ key: 'PAY-9' }) }])).story('acme', 'default', 'PAY-124');
  assert.equal(s.state, 'unavailable');
});

test("a criterion's verdict: a failure or error fails it, a pass passes it, cancelled cases do not count", () => {
  assert.equal(verdictOf([{ status: 'passed' }, { status: 'passed' }]), 'passed');
  assert.equal(verdictOf([{ status: 'passed' }, { status: 'failed' }]), 'failed');
  assert.equal(verdictOf([{ status: 'error' }]), 'failed');
  assert.equal(verdictOf([{ status: 'passed' }, { status: 'cancelled' }]), 'passed');
  assert.equal(verdictOf([{ status: 'cancelled' }]), 'no_test');
  assert.equal(verdictOf([]), 'no_test');
});

test("rows: DI Definition's criteria in its order with their text, then the tests' unknown ones; without it, the tests' by number", () => {
  const at = new Date('2026-12-14T10:00:00Z');
  const cov = [
    { environment: 'qa', criterion: 'AC-10', runId: 'r1', runAt: at, cases: [{ testCase: 'a', status: 'passed' }] },
    { environment: 'qa', criterion: 'AC-2', runId: 'r1', runAt: at, cases: [{ testCase: 'a', status: 'passed' }, { testCase: 'b', status: 'failed' }] },
    { environment: 'prod', criterion: 'AC-2', runId: 'r2', runAt: at, cases: [{ testCase: 'a', status: 'passed' }] },
  ];
  const withDefinition = storyCoverage([{ id: 'AC-1', text: 'one' }, { id: 'AC-2', text: 'two' }], cov);
  assert.deepEqual(withDefinition.environments, ['prod', 'qa']);
  assert.deepEqual(withDefinition.rows.map((r) => [r.id, r.text, r.known, Object.fromEntries(Object.entries(r.cells).map(([e, c]) => [e, c.verdict]))]), [
    ['AC-1', 'one', true, {}],
    ['AC-2', 'two', true, { qa: 'failed', prod: 'passed' }],
    ['AC-10', null, false, { qa: 'passed' }],
  ]);
  assert.deepEqual(withDefinition.rows[1]!.cells.qa, { verdict: 'failed', runId: 'r1', runAt: at, passed: 1, failed: 1 });
  const alone = storyCoverage(null, cov);
  assert.deepEqual(alone.rows.map((r) => [r.id, r.known]), [['AC-2', null], ['AC-10', null]]);
  assert.deepEqual(storyCoverage(null, []), { environments: [], rows: [] });
});
