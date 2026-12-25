import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.ts';
import { createVerifier } from '../src/auth/oidc.ts';
import { GATEWAY_TOKEN_MIN_MS, MODEL_FAILURE_MS, modelSource, parseConnection } from '../src/quality/model-gateway.ts';
import { newUploadToken } from '../src/quality/model.ts';
import { memoryQualityStore } from '../src/quality/store.ts';
import { AUDIENCE, ISSUER, JWKS, agentToken, serviceToken, token as suiteToken } from './helpers.ts';
import { perOrg } from './web-fixtures.ts';

const IDENTITY = new URL(ISSUER).origin;
const CONNECTION = {
  organization: 'acme',
  base_url: 'https://llm.acme.example.com',
  auth: 'app_key',
  protocol: 'anthropic',
  default_model: 'delivery-default',
  fast_model: 'delivery-fast',
  listing: { at: '2026-12-18T09:12:00Z', outcome: 'listed', protocol: 'anthropic', models: ['delivery-default', 'delivery-fast'], via: 'di-definition' },
  checks: [],
  updated_at: '2026-12-18T09:10:00Z',
  updated_by: { name: 'Ola Nowak', id: '4f1c2a7e-0b1d-4c8e-9a51-2d3e4f5a6b7c' },
};

/** A fake DI Identity: discovery, the token endpoint for both clients, and the model connection of each organization. */
function setup(over: { connections?: Record<string, unknown>; status?: number; modelSecret?: string | null; clock?: { t: number } } = {}) {
  const clock = over.clock ?? { t: Date.parse('2026-12-18T12:00:00Z') };
  const calls: { url: string; auth?: string; client?: string; scope?: string }[] = [];
  let minted = 0;
  const fetchImpl = (async (url: string | URL, init: RequestInit = {}) => {
    const u = String(url);
    const headers = (init.headers ?? {}) as Record<string, string>;
    const body = typeof init.body === 'string' ? new URLSearchParams(init.body) : null;
    calls.push({ url: u, auth: headers.authorization, client: body?.get('client_id') ?? undefined, scope: body?.get('scope') ?? undefined });
    if (u === `${ISSUER}/.well-known/openid-configuration`) return Response.json({ issuer: ISSUER, token_endpoint: `${ISSUER}/protocol/openid-connect/token` });
    if (u === `${ISSUER}/protocol/openid-connect/token`) {
      const client = body?.get('client_id');
      if (client === 'di-quality-model' && body?.get('client_secret') !== 'model-secret') return Response.json({ error: 'unauthorized_client' }, { status: 401 });
      // Like Keycloak after DI Identity's `configure` (step 8a): only the organizations it knows have a gateway scope.
      const scope = body?.get('scope');
      if (scope != null && !['model-gateway-acme', 'model-gateway-globex'].includes(scope)) return Response.json({ error: 'invalid_scope', error_description: 'Invalid scopes: ' + scope }, { status: 400 });
      minted += 1;
      return Response.json({ access_token: `${client}-token-${minted}`, expires_in: 300 });
    }
    if (u.startsWith(`${IDENTITY}/api/suite/model-connection?`)) {
      if (over.status) return Response.json({ error: 'refused' }, { status: over.status });
      const org = new URL(u).searchParams.get('organization')!;
      const found = (over.connections ?? { acme: CONNECTION })[org];
      return found ? Response.json(found) : Response.json({ error: 'the organization has no model connection' }, { status: 404 });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  const store = memoryQualityStore();
  const now = () => clock.t;
  const source = modelSource(
    { issuer: ISSUER, clientId: AUDIENCE, clientSecret: 'client-secret', modelClientId: 'di-quality-model', modelClientSecret: over.modelSecret === undefined ? 'model-secret' : over.modelSecret },
    { fetchImpl, now },
  );
  const app = buildApp({
    version: 't',
    verifier: createVerifier({ issuer: ISSUER, audience: AUDIENCE, serviceClients: ['di-channels'], authorizedParties: ['di-quality-cli'], fetchJwks: async () => JWKS }),
    checkDatabase: async () => {},
    model: { store, source, now },
  });
  return { app, store, calls, clock };
}

async function uploadToken(s: ReturnType<typeof setup>, organization = 'acme') {
  const now = new Date(s.clock.t);
  const project = await s.store.createProject({ organization, slug: 'shop', name: 'Shop', createdBy: 'Ola Nowak' }, now);
  const t = newUploadToken();
  await s.store.createToken(project.id, { hash: t.hash, label: 'CI', createdBy: 'Ola Nowak', expiresAt: new Date(now.getTime() + 86_400_000) }, now);
  return t.value;
}

const personToken = (orgs: Record<string, string[]>, claims: Record<string, unknown> = {}) =>
  suiteToken({ azp: 'di-quality-cli', name: 'Jan Kowalski', organization: perOrg(orgs), ...claims });
const ask = (s: ReturnType<typeof setup>, bearer: string | null, headers: Record<string, string> = {}) =>
  s.app.inject({ url: '/api/v1/model', headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...headers } });
const connectionCalls = (s: ReturnType<typeof setup>) => s.calls.filter((c) => c.url.includes('/api/suite/model-connection'));

test("a project's upload token gets its organization's connection, without a key or a token for a gateway that takes a key", async () => {
  const s = setup();
  const res = await ask(s, await uploadToken(s));
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.deepEqual(res.json(), {
    connection: { organization: 'acme', base_url: 'https://llm.acme.example.com', auth: 'app_key', protocol: 'anthropic', default_model: 'delivery-default', fast_model: 'delivery-fast' },
  });
  const [read] = connectionCalls(s);
  assert.equal(read!.url, `${IDENTITY}/api/suite/model-connection?organization=acme`);
  assert.equal(read!.auth, 'Bearer di-quality-token-1', "with DI Quality's own service token");
});

test('a gateway that trusts suite tokens: a token of the model client with at least the minimum left, a new one after that', async () => {
  const s = setup({ connections: { acme: { ...CONNECTION, auth: 'suite_token' } } });
  const bearer = await uploadToken(s);
  const first = (await ask(s, bearer)).json();
  assert.equal(first.connection.auth, 'suite_token');
  assert.equal(first.gateway_token.access_token, 'di-quality-model-token-2');
  assert.equal(first.gateway_token.expires_in, 300);
  s.clock.t += 300_000 - GATEWAY_TOKEN_MIN_MS - 1000;
  const same = (await ask(s, bearer)).json();
  assert.equal(same.gateway_token.access_token, 'di-quality-model-token-2', 'kept while enough of it is left');
  assert.ok(same.gateway_token.expires_in * 1000 >= GATEWAY_TOKEN_MIN_MS);
  s.clock.t += 2000;
  assert.equal((await ask(s, bearer)).json().gateway_token.access_token, 'di-quality-model-token-3', 'then a new one');
  assert.deepEqual(s.calls.filter((c) => c.client === 'di-quality-model').length, 2);
  assert.deepEqual(s.calls.filter((c) => c.client === 'di-quality-model').map((c) => c.scope), ['model-gateway-acme', 'model-gateway-acme'], "asked for the organization's gateway scope");
  assert.equal(s.calls.find((c) => c.client === AUDIENCE)?.scope, undefined, "DI Quality's own service token has no gateway scope");
});

test("step 8e: each organization's gateway gets a token asked for that organization only, kept apart", async () => {
  const suite = { ...CONNECTION, auth: 'suite_token' };
  const s = setup({ connections: { acme: suite, globex: { ...suite, organization: 'globex' } } });
  const acmeUpload = await uploadToken(s, 'acme');
  const acme = (await ask(s, acmeUpload)).json().gateway_token.access_token;
  const globex = (await ask(s, await uploadToken(s, 'globex'))).json().gateway_token.access_token;
  assert.notEqual(acme, globex, 'never the other organization\'s token');
  assert.deepEqual(s.calls.filter((c) => c.client === 'di-quality-model').map((c) => c.scope), ['model-gateway-acme', 'model-gateway-globex']);
  assert.equal((await ask(s, acmeUpload)).json().gateway_token.access_token, acme, "acme's own token is kept for acme");
});

test('step 8e: an organization without a gateway scope (invalid_scope) gets a 503 and no token', async () => {
  const s = setup({ connections: { initech: { ...CONNECTION, organization: 'initech', auth: 'suite_token' } } });
  const res = await ask(s, await uploadToken(s, 'initech'));
  assert.equal(res.statusCode, 503);
  assert.equal(res.json().gateway_token, undefined);
  assert.match(res.json().error, /no gateway scope for the organization initech in DI Identity/);
  assert.doesNotMatch(JSON.stringify(res.json()), /Invalid scopes/, "never the identity service's description");
});

test('a gateway that trusts suite tokens without the model client secret: 503, never a connection without its token', async () => {
  const s = setup({ connections: { acme: { ...CONNECTION, auth: 'suite_token' } }, modelSecret: null });
  const res = await ask(s, await uploadToken(s));
  assert.equal(res.statusCode, 503);
  assert.match(res.json().error, /no model client \(SUITE_MODEL_CLIENT_SECRET\)/);
  const wrong = setup({ connections: { acme: { ...CONNECTION, auth: 'suite_token' } }, modelSecret: 'not-it' });
  const refused = await ask(wrong, await uploadToken(wrong));
  assert.equal(refused.statusCode, 503);
  assert.equal(refused.json().error, 'DI Quality could not get a token for the gateway from DI Identity');
});

test('no connection set: 404 with the organization, so qa uses its own settings', async () => {
  const s = setup({ connections: {} });
  const res = await ask(s, await uploadToken(s));
  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.json(), { error: 'the organization has no model connection', organization: 'acme' });
});

test('DI Identity refusing DI Quality is a 503 naming the role, kept a minute, then asked again', async () => {
  const s = setup({ status: 403 });
  const bearer = await uploadToken(s);
  const res = await ask(s, bearer);
  assert.equal(res.statusCode, 503);
  assert.match(res.json().error, /di-identity:model-connection-reader/);
  assert.equal(res.headers['retry-after'], '60');
  await ask(s, bearer);
  assert.equal(connectionCalls(s).length, 1, 'the failure is kept');
  s.clock.t += MODEL_FAILURE_MS + 1;
  await ask(s, bearer);
  assert.equal(connectionCalls(s).length, 2);
});

test("an answer outside the contract is a 503: another organization, a base_url ending in /v1, an unknown auth", async () => {
  for (const [what, value] of [
    ['organization', { ...CONNECTION, organization: 'globex' }],
    ['base_url', { ...CONNECTION, base_url: 'https://llm.acme.example.com/v1' }],
    ['auth', { ...CONNECTION, auth: 'password' }],
  ] as const) {
    const s = setup({ connections: { acme: value } });
    const res = await ask(s, await uploadToken(s));
    assert.equal(res.statusCode, 503, what);
    assert.match(res.json().error, /cannot be read/, what);
  }
});

test('a person from qa login: an editor or admin in exactly one organization; never a viewer, an agent or a service', async () => {
  const s = setup({ connections: { acme: CONNECTION, globex: { ...CONNECTION, organization: 'globex' } } });
  assert.equal((await ask(s, personToken({ acme: ['editor'], initech: ['viewer'] }))).json().connection.organization, 'acme');
  const both = personToken({ acme: ['editor'], globex: ['admin'] });
  const which = await ask(s, both);
  assert.equal(which.statusCode, 409);
  assert.match(which.json().error, /acme, globex; a sign-in works in one: run qa login --organization <alias>/);
  assert.equal((await ask(s, both, { 'x-quality-organization': 'globex' })).statusCode, 409, 'the old header chooses nothing');
  assert.equal((await ask(s, personToken({ globex: ['admin'] }))).json().connection.organization, 'globex');
  const header = await ask(s, personToken({ acme: ['editor'] }), { 'x-quality-organization': 'globex' });
  assert.equal(header.json().connection.organization, 'acme', 'a header naming another organization changes nothing');
  assert.equal((await ask(s, personToken({ acme: ['viewer'] }))).statusCode, 403, 'a viewer');
  assert.equal((await ask(s, agentToken())).statusCode, 403, 'an agent');
  assert.equal((await ask(s, serviceToken())).statusCode, 403, 'a service account');
  const none = await ask(s, null);
  assert.equal(none.statusCode, 401);
  assert.equal(none.headers['www-authenticate'], 'Bearer');
  assert.equal((await ask(s, newUploadToken().value)).statusCode, 401, 'an unknown upload token');
  const expired = await ask(s, personToken({ acme: ['editor'] }, { exp: Math.floor(Date.now() / 1000) - 600 }));
  assert.equal(expired.statusCode, 401);
  assert.match(expired.json().error, /run qa login again/);
});

test('each credential has a bucket of 10, then one request every 6 seconds', async () => {
  const s = setup();
  const bearer = await uploadToken(s);
  for (let i = 0; i < 10; i++) assert.equal((await ask(s, bearer)).statusCode, 200, `request ${i + 1}`);
  const limited = await ask(s, bearer);
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.headers['retry-after'], '6');
  assert.equal((await ask(s, personToken({ acme: ['editor'] }))).statusCode, 200, 'a person has a bucket of their own');
  s.clock.t += 6000;
  assert.equal((await ask(s, bearer)).statusCode, 200);
});

test('parseConnection keeps only what qa uses and accepts a protocol not detected yet', () => {
  const kept = parseConnection({ ...CONNECTION, protocol: null, fast_model: null }, 'acme');
  assert.deepEqual(kept, { organization: 'acme', base_url: 'https://llm.acme.example.com', auth: 'app_key', protocol: null, default_model: 'delivery-default', fast_model: null });
  assert.throws(() => parseConnection({ ...CONNECTION, default_model: 'has space' }, 'acme'), /default_model/);
  assert.throws(() => parseConnection({ ...CONNECTION, base_url: 'http://llm.acme.example.com' }, 'acme'), /base_url/);
});
