import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CONTRACT_PATTERNS, SUITE_APPS_CACHE_MS, SUITE_APPS_FAILURE_MS, parseApplications, suiteApps } from '../src/web/suite-apps.ts';
import { ISSUER } from './helpers.ts';

const SUB = '5b0c2f9e-1f7a-4c1e-9f55-6d1a2b3c4d5e';
const schema = JSON.parse(readFileSync('contract/applications.schema.json', 'utf8'));
const example = JSON.parse(readFileSync('contract/examples/applications.json', 'utf8'));

test('the patterns are those of the pinned contract', () => {
  const same = (mine: RegExp, theirs: string) => assert.equal(mine.source, new RegExp(theirs).source);
  same(CONTRACT_PATTERNS.organization, schema.properties.organization.pattern);
  same(CONTRACT_PATTERNS.generated_at, schema.properties.generated_at.pattern);
  const app = schema.$defs.application.properties;
  same(CONTRACT_PATTERNS.app, app.app.pattern);
  same(CONTRACT_PATTERNS.url, app.url.pattern);
  assert.equal(schema.properties.applications.maxItems, 30);
  assert.deepEqual(Object.keys(app).sort(), ['access', 'app', 'name', 'url']);
});

test('the contract example parses; anything outside the contract does not', () => {
  assert.equal(parseApplications(example).applications.length, example.applications.length);
  const app = (over: Record<string, unknown>) => ({ ...example, applications: [{ app: 'di-release', name: 'DI Release', url: null, access: true, ...over }] });
  for (const bad of [
    { ...example, extra: 1 },
    { ...example, organization: 'Acme' },
    { ...example, generated_at: '2026-12-11' },
    { ...example, applications: Array.from({ length: 31 }, () => example.applications[0]) },
    app({ app: 'X' }),
    app({ name: '' }),
    app({ name: 'x'.repeat(61) }),
    app({ url: 'javascript:alert(1)' }),
    app({ url: 'http://release.example.com' }),
    app({ url: 'https://u:p@release.example.com' }),
    app({ url: 'https://release.example.com/?q=1' }),
    app({ access: 'yes' }),
    app({ roles: ['admin'] }),
  ]) {
    assert.throws(() => parseApplications(bad), JSON.stringify(bad).slice(0, 80));
  }
});

function fakeIdentity(answers: Array<{ status: number; body?: unknown }>) {
  const calls: string[] = [];
  let tokens = 0;
  const fetchImpl = (async (url: string | URL, init: RequestInit = {}) => {
    const u = String(url);
    calls.push(u);
    if (u.endsWith('/.well-known/openid-configuration')) return Response.json({ issuer: ISSUER, token_endpoint: `${ISSUER}/protocol/openid-connect/token` });
    if (u.endsWith('/token')) {
      assert.match(String(init.body), /grant_type=client_credentials/);
      return Response.json({ access_token: `t${++tokens}`, expires_in: 300 });
    }
    const next = answers.shift() ?? { status: 500 };
    return next.body === undefined ? new Response('', { status: next.status }) : Response.json(next.body, { status: next.status });
  }) as typeof fetch;
  return { calls, fetchImpl, tokens: () => tokens };
}

const list = { organization: 'acme', generated_at: '2026-12-14T10:00:00Z', applications: [{ app: 'di-quality', name: 'DI Quality', url: 'https://quality.example.test', access: true }] };

test('asks the identity service on its own origin, keeps the list 5 minutes and a failure 1 minute', async () => {
  let now = 1_000_000;
  const logs: string[] = [];
  const idp = fakeIdentity([{ status: 200, body: list }, { status: 503 }, { status: 200, body: list }]);
  const apps = suiteApps({ issuer: ISSUER, clientId: 'di-quality', clientSecret: 's' }, { fetchImpl: idp.fetchImpl, now: () => now, log: (r) => logs.push(r) });
  assert.deepEqual(await apps.forPerson('acme', SUB), { organization: 'acme', applications: list.applications });
  assert.ok(idp.calls.includes(`${new URL(ISSUER).origin}/api/suite/applications?organization=acme&sub=${SUB}`));
  const asked = idp.calls.length;
  await apps.forPerson('acme', SUB);
  assert.equal(idp.calls.length, asked, 'cached');
  now += SUITE_APPS_CACHE_MS + 1;
  assert.equal(await apps.forPerson('acme', SUB), null, 'a failure never throws');
  assert.deepEqual(logs, ['the applications list answered HTTP 503']);
  now += SUITE_APPS_FAILURE_MS - 10;
  assert.equal(await apps.forPerson('acme', SUB), null, 'the failure is kept a minute');
  now += 20;
  assert.ok(await apps.forPerson('acme', SUB));
});

test('a refused token is replaced once; not a member is null; a list of another organization is refused', async () => {
  const idp = fakeIdentity([{ status: 401 }, { status: 200, body: list }]);
  const apps = suiteApps({ issuer: ISSUER, clientId: 'di-quality', clientSecret: 's' }, { fetchImpl: idp.fetchImpl });
  assert.ok(await apps.forPerson('acme', SUB));
  assert.equal(idp.tokens(), 2);
  const none = fakeIdentity([{ status: 404 }]);
  assert.equal(await suiteApps({ issuer: ISSUER, clientId: 'di-quality', clientSecret: 's' }, { fetchImpl: none.fetchImpl }).forPerson('acme', SUB), null);
  const logs: string[] = [];
  const other = fakeIdentity([{ status: 200, body: { ...list, organization: 'globex' } }]);
  assert.equal(await suiteApps({ issuer: ISSUER, clientId: 'di-quality', clientSecret: 's' }, { fetchImpl: other.fetchImpl, log: (r) => logs.push(r) }).forPerson('acme', SUB), null);
  assert.deepEqual(logs, ['the applications list is for another organization']);
});

test('a bad organization or person id is never sent', async () => {
  const idp = fakeIdentity([]);
  const apps = suiteApps({ issuer: ISSUER, clientId: 'di-quality', clientSecret: 's' }, { fetchImpl: idp.fetchImpl });
  assert.equal(await apps.forPerson('../admin', SUB), null);
  assert.equal(await apps.forPerson('acme', 'not-a-uuid'), null);
  assert.deepEqual(idp.calls, []);
});

test('a token endpoint on another host is refused', async () => {
  const logs: string[] = [];
  const fetchImpl = (async () => Response.json({ issuer: ISSUER, token_endpoint: 'https://evil.example/token' })) as unknown as typeof fetch;
  const apps = suiteApps({ issuer: ISSUER, clientId: 'di-quality', clientSecret: 's' }, { fetchImpl, log: (r) => logs.push(r) });
  assert.equal(await apps.forPerson('acme', SUB), null);
  assert.deepEqual(logs, ['the identity service gave no token endpoint of its own']);
});
