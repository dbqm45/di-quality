import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { buildApp } from '../src/app.ts';
import { createVerifier } from '../src/auth/oidc.ts';
import { MESSAGE_LEFT_OUT, errorForLog } from '../src/logging.ts';
import { memoryQualityStore } from '../src/quality/store.ts';
import { memorySessionStore } from '../src/web/sessions.ts';
import { AUDIENCE, ISSUER, JWKS, token } from './helpers.ts';
import { PUBLIC, cookieValue, perOrg } from './web-fixtures.ts';

/** The service with its real logger, and the lines it wrote. */
async function setup() {
  const lines: string[] = [];
  const store = memoryQualityStore();
  const fetchImpl = (async (url: string | URL) =>
    String(url).endsWith('/token')
      ? Response.json({ access_token: token({ organization: perOrg({ acme: ['admin'] }) }) })
      : Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/auth`, token_endpoint: `${ISSUER}/token` })) as typeof fetch;
  const app = buildApp({
    version: 't', logger: { write: (line) => void lines.push(line) }, checkDatabase: async () => {},
    verifier: createVerifier({ issuer: ISSUER, audience: AUDIENCE, fetchJwks: async () => JWKS }),
    web: { issuer: ISSUER, clientId: AUDIENCE, clientSecret: 'client-secret', publicUrl: PUBLIC, sessions: memorySessionStore(), store, retentionDays: 90, fetchImpl },
  });
  const login = await app.inject({ url: '/login' });
  const state = new URL(login.headers.location as string).searchParams.get('state')!;
  const back = await app.inject({ url: `/callback?state=${state}&code=one-time-code`, headers: { cookie: `dq_login=${state}` } });
  const cookie = cookieValue(back, 'dq_session')!;
  const entries = () => lines.map((l) => JSON.parse(l) as { msg: string; level: number; req?: Record<string, unknown>; res?: unknown; err?: Record<string, unknown> });
  return { app, store, lines, entries, state, cookie, get: (url: string) => app.inject({ url, headers: { cookie: `dq_session=${cookie}` } }) };
}

test("a request is logged with its method and route, never its address: no other organization's name, no sign-in code", async () => {
  const s = await setup();
  assert.equal((await s.get('/o/zebra/p/secret-project/e/ex-9?env=secret-env')).statusCode, 404);
  const requests = s.entries().filter((e) => e.msg === 'incoming request').map((e) => e.req);
  assert.deepEqual(requests.map((r) => `${r!.method} ${r!.route}`), ['GET /login', 'GET /callback', 'GET /o/:org/p/:slug/e/:id']);
  assert.deepEqual(Object.keys(requests[2]!).sort(), ['method', 'remoteAddress', 'route']);
  assert.ok(s.entries().some((e) => e.msg === 'request completed' && (e.res as { statusCode: number }).statusCode === 404), 'the outcome is still there');
  const log = s.lines.join('');
  for (const secret of ['zebra', 'secret-project', 'ex-9', 'secret-env', 'one-time-code', s.state, s.cookie]) assert.ok(!log.includes(secret), secret);
});

test('an address the service does not have is logged without it and answered as before', async () => {
  const s = await setup();
  const res = await s.get('/orgs/zebra?x=1');
  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.json(), { message: 'Route GET:/orgs/zebra?x=1 not found', error: 'Not Found', statusCode: 404 });
  assert.equal((await s.get('/o/%zz-zebra')).statusCode, 400);
  assert.equal((await s.get(`/o/${'zebra'.repeat(50)}`)).statusCode, 414);
  assert.equal(s.entries().findLast((e) => e.msg === 'incoming request')!.req!.route, null);
  assert.ok(!s.lines.join('').includes('zebra'));
});

test('a failed request is logged with what failed and where, without values from the database', async () => {
  const s = await setup();
  s.store.projects = async () => {
    const err = new pg.DatabaseError('duplicate key value "zebra-message"', 1, 'error');
    Object.assign(err, { code: '23505', detail: 'Key (organization, slug)=(zebra, shop) already exists.', where: 'zebra-where', table: 'projects', constraint: 'projects_organization_slug_key' });
    throw err;
  };
  const res = await s.get('/o/acme');
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.json(), { error: 'internal error' });
  const { err } = s.entries().find((e) => e.msg === 'request failed')!;
  assert.equal(err!.code, '23505');
  assert.equal(err!.table, 'projects');
  assert.equal(err!.constraint, 'projects_organization_slug_key');
  assert.match(String(err!.stack), /logging\.test\.ts/, 'where it was thrown');
  assert.ok(!s.lines.join('').includes('zebra'));
});

test("an error in the log: this service's own message stays, a library's goes, the cause by the same rule", () => {
  const own = errorForLog(new Error('the token endpoint sent no access token', { cause: Object.assign(new Error('getaddrinfo zebra'), { code: 'ENOTFOUND' }) })) as Record<string, unknown>;
  assert.equal(own.message, 'the token endpoint sent no access token');
  assert.deepEqual([(own.cause as Record<string, unknown>).code, (own.cause as Record<string, unknown>).message], ['ENOTFOUND', MESSAGE_LEFT_OUT]);
  assert.ok(!JSON.stringify(own).includes('zebra'));
  let parse!: Error;
  try {
    JSON.parse('zebra');
  } catch (err) {
    parse = err as Error;
  }
  assert.ok(!JSON.stringify(errorForLog(parse)).includes('zebra'), 'JSON.parse quotes what it read');
  const multiline = Object.assign(new Error('bad value\n    at zebra'), { code: '22P02' });
  assert.ok(!JSON.stringify(errorForLog(multiline)).includes('zebra'));
  assert.equal(errorForLog('a reason' as unknown as Error), 'a reason', 'a reason given as text is kept');
});
