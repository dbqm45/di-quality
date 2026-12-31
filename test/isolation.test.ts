import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { buildApp } from '../src/app.ts';
import { createVerifier } from '../src/auth/oidc.ts';
import { runMigrations } from '../src/db/migrate.ts';
import { createPool } from '../src/db/pool.ts';
import { newUploadToken } from '../src/quality/model.ts';
import { postgresQualityStore } from '../src/quality/store.ts';
import { postgresSessionStore } from '../src/web/sessions.ts';
import { AUDIENCE, ISSUER, JWKS, token as suiteToken } from './helpers.ts';
import { post, send, upload } from './quality-fixtures.ts';
import { PUBLIC, cookieValue, perOrg } from './web-fixtures.ts';

/**
 * No organization sees or changes anything of another (docs/plan-wielodostepnosc.md, step 2): every route of the service
 * on a real Postgres, with two organizations whose projects and runs have the same ids. What belongs to one carries its
 * mark, so an answer to the other that holds the mark is a leak. A route missing from ROUTES fails the test: say there
 * whether it gives an organization's data and, if so, add how another organization would try it to `attempts()`.
 */
const url = process.env.TEST_DATABASE_URL;
const skip = !url && !process.env.CI && 'TEST_DATABASE_URL is not set';
/** Its own schema: test files run at the same time, and test/db.test.ts drops the tables of the default one. */
const SCHEMA = 'isolation_test';

const ROUTES: Record<string, 'data' | 'no organization data'> = {
  'GET /health': 'no organization data',
  'GET /': 'no organization data',
  'GET /login': 'no organization data',
  'GET /callback': 'no organization data',
  'POST /logout': 'no organization data',
  'POST /organization': 'data',
  'GET /assets/:name': 'no organization data',
  'GET /api/me': 'no organization data', // the caller's own token, read back
  'POST /api/v1/executions': 'data',
  'GET /api/v1/model': 'data',
  'GET /o/:org': 'data',
  'POST /o/:org/projects': 'data',
  'POST /o/:org/definition-token': 'data',
  'POST /o/:org/definition-token/remove': 'data',
  'GET /o/:org/p/:slug': 'data',
  'GET /o/:org/p/:slug/e/:id': 'data',
  'GET /o/:org/p/:slug/e/:id/report.html': 'data',
  'GET /o/:org/p/:slug/e/:id/results.json': 'data',
  'GET /o/:org/p/:slug/e/:id/junit.xml': 'data',
  'GET /o/:org/p/:slug/s/:key': 'data',
  'POST /o/:org/p/:slug/definition': 'data',
  'GET /o/:org/p/:slug/trust': 'data',
  'GET /o/:org/p/:slug/t/:case': 'data',
  'POST /o/:org/p/:slug/trust/ignore': 'data',
  'POST /o/:org/p/:slug/trust/restore': 'data',
  'POST /o/:org/p/:slug/tokens': 'data',
  'POST /o/:org/p/:slug/tokens/:id/revoke': 'data',
  'POST /o/:org/p/:slug/delete': 'data',
};

interface Side {
  org: string;
  /** In every text of the organization's data, and nowhere else. */
  mark: string;
  /** A run, a story and a project only this organization has; `shop` and `ex-same` both have. */
  run: string;
  story: string;
  project: string;
}
const ACME: Side = { org: 'acme', mark: 'applemark', run: 'ex-acme-only', story: 'APPLE-1', project: 'acme-only' };
const GLOBEX: Side = { org: 'globex', mark: 'zebramark', run: 'ex-globex-only', story: 'ZEBRA-1', project: 'globex-only' };

/** The service on Postgres with fakes for the suite's other applications, which note whose data they were asked for. */
async function service() {
  assert.ok(url, 'TEST_DATABASE_URL must be set in CI: this test may not be skipped there');
  const admin = createPool({ databaseUrl: url, databaseSsl: false });
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`CREATE SCHEMA ${SCHEMA}`);
  await admin.end();
  const own = new URL(url);
  own.searchParams.set('options', `-csearch_path=${SCHEMA}`);
  const pool = createPool({ databaseUrl: own.href, databaseSsl: false });
  await runMigrations(pool);

  const store = postgresQualityStore(pool);
  const sessions = postgresSessionStore(pool);
  const asked: string[] = [];
  const log: string[] = [];
  let accessToken = '';
  const fetchImpl = (async (address: string | URL) =>
    String(address).endsWith('/token')
      ? Response.json({ access_token: accessToken })
      : Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/auth`, token_endpoint: `${ISSUER}/token` })) as typeof fetch;

  const routes = new Set<string>();
  const onApp = (message: unknown) => {
    (message as { fastify: FastifyInstance }).fastify.addHook('onRoute', (route) => {
      for (const method of [route.method].flat()) if (method !== 'HEAD') routes.add(`${method} ${route.url}`);
    });
  };
  subscribe('fastify.initialization', onApp);
  const app = buildApp({
    version: 't',
    logger: { write: (line) => void log.push(line) },
    verifier: createVerifier({ issuer: ISSUER, audience: AUDIENCE, authorizedParties: ['di-quality-cli'], fetchJwks: async () => JWKS }),
    checkDatabase: async () => {},
    web: {
      issuer: ISSUER, clientId: AUDIENCE, clientSecret: 'client-secret', publicUrl: PUBLIC, sessions, store, retentionDays: 90, fetchImpl, tokenKey: Buffer.alloc(32, 5),
      suiteApps: { forPerson: async (organization) => { asked.push(organization); return null; } },
      definition: {
        forget: (organization) => void asked.push(organization),
        story: async (organization, _workspace, key) => {
          asked.push(organization);
          const side = [ACME, GLOBEX].find((s) => s.org === organization && s.story === key);
          return side
            ? { state: 'found', story: { key, type: 'story', title: `Story ${side.mark}`, url: null, criteria: [{ id: 'AC-1', text: `Criterion ${side.mark}` }] } }
            : { state: 'unknown' };
        },
      },
    },
    api: { store, publicUrl: PUBLIC },
    model: {
      store,
      source: {
        connection: async (organization) => {
          asked.push(organization);
          const side = [ACME, GLOBEX].find((s) => s.org === organization)!;
          return { state: 'set', connection: { organization, base_url: `https://${side.mark}.example.test`, auth: 'app_key', protocol: 'openai', default_model: null, fast_model: null } };
        },
        gatewayToken: async () => null,
      },
    },
  });
  await app.ready();
  unsubscribe('fastify.initialization', onApp);

  /** A person signed in through the suite in a browser, with these roles per organization. */
  const signIn = async (roles: Record<string, string[]>, name: string) => {
    accessToken = suiteToken({ name, organization: perOrg(roles) });
    const login = await app.inject({ url: '/login' });
    const state = new URL(login.headers.location as string).searchParams.get('state')!;
    const cookie = cookieValue(await app.inject({ url: `/callback?state=${state}&code=abc`, headers: { cookie: `dq_login=${state}` } }), 'dq_session')!;
    const { csrf } = (await sessions.get(createHash('sha256').update(cookie).digest('hex'), new Date()))!;
    return {
      get: (path: string, method: 'GET' | 'HEAD' = 'GET') => app.inject({ method, url: path, headers: { cookie: `dq_session=${cookie}` } }),
      form: (path: string, fields: Record<string, string> = {}) => post(app, cookie, path, { csrf, ...fields }),
    };
  };
  return { app, pool, store, asked, log, routes, signIn };
}
type Service = Awaited<ReturnType<typeof service>>;

const cliToken = (roles: Record<string, string[]>, name: string) => suiteToken({ azp: 'di-quality-cli', name, organization: perOrg(roles) });

/** A run whose every text carries the organization's mark. */
const runOf = (side: Side, id: string, project = 'shop') => {
  const u = upload({ id, project, environment: side.mark, tags: [side.story, `${side.story}:AC-1`], cases: [{ id: `case-${side.mark}`, status: 'passed' }] });
  u.results.source.scenario = `Scenario ${side.mark}`;
  return { ...u, report_html: `<h1>${side.mark}</h1>`, junit_xml: `<testsuites name="${side.mark}"/>`, context: { ...u.context, repo: `${side.mark}/shop`, items: [side.story] } };
};

/** Fills an organization the way its people do, through the service: two projects, an upload token, three runs. */
async function fill(s: Service, side: Side) {
  const admin = await s.signIn({ [side.org]: ['admin'] }, `Admin ${side.mark}`);
  for (const slug of ['shop', side.project]) {
    assert.equal((await admin.form(`/o/${side.org}/projects`, { name: `${slug} ${side.mark}`, slug })).statusCode, 303);
  }
  assert.equal((await admin.form(`/o/${side.org}/definition-token`, { token: `dit_${side.mark.padEnd(43, 'x')}` })).statusCode, 303);
  const project = (await s.store.project(side.org, 'shop'))!;
  const { value, hash } = newUploadToken();
  const { id: tokenId } = await s.store.createToken(project.id, { hash, label: `CI ${side.mark}`, createdBy: `Admin ${side.mark}`, expiresAt: new Date(Date.now() + 86_400_000) }, new Date());
  for (const id of ['ex-same', side.run]) assert.equal((await send(s.app, value, runOf(side, id))).statusCode, 201);
  assert.equal((await send(s.app, cliToken({ [side.org]: ['editor'] }, `Editor ${side.mark}`), runOf(side, 'ex-person', side.project))).statusCode, 201);
  // An ignored proposal (DV8): another organization may neither list it again nor see its reason.
  await s.store.ignoreProposal(project.id, { kind: 'always_cancelled', subject: `case-${side.mark}`, reason: `Reason ${side.mark}`, ignoredBy: `Admin ${side.mark}` }, new Date());
  return { admin, token: value, tokenId };
}

/** Everything the database holds of an organization. */
async function everythingOf(pool: pg.Pool, org: string) {
  const out: Record<string, unknown[]> = {};
  out.projects = (await pool.query('SELECT to_jsonb(p) AS row FROM projects p WHERE organization = $1 ORDER BY id', [org])).rows;
  out.definition_tokens = (await pool.query('SELECT to_jsonb(t) AS row FROM definition_tokens t WHERE organization = $1', [org])).rows;
  for (const table of ['upload_tokens', 'executions', 'execution_files', 'criterion_results', 'project_events', 'test_results', 'trust_ignores']) {
    out[table] = (await pool.query(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE project_id IN (SELECT id FROM projects WHERE organization = $1) ORDER BY to_jsonb(t)::text`, [org])).rows;
  }
  return out;
}

interface Attempt {
  route: string;
  what: string;
  status: number;
  /** The address it asks for: a refusal may repeat it, and nothing else of the other organization. */
  path?: string;
  ask: () => Promise<{ statusCode: number; body: string; headers: Record<string, unknown> }>;
}

/** How someone of `me` would reach `other`, for each route with data. */
function attempts(s: Service, me: Side, other: Side, person: Awaited<ReturnType<Service['signIn']>>, credentials: { cli: string; token: string; otherTokenId: number }): Attempt[] {
  const o = `/o/${other.org}`;
  const mine = `/o/${me.org}/p/shop`;
  const { cli, token, otherTokenId } = credentials;
  const named = { 'x-quality-organization': other.org };
  const get = (route: string, what: string, path: string, status = 404): Attempt[] => [
    { route: `GET ${route}`, what, status, path, ask: () => person.get(path) },
    { route: `GET ${route}`, what: `${what} (HEAD)`, status, path, ask: () => person.get(path, 'HEAD') },
  ];
  const form = (route: string, what: string, path: string, fields: Record<string, string> = {}): Attempt => ({ route: `POST ${route}`, what, status: 404, path, ask: () => person.form(path, fields) });
  const model = (what: string, bearer: string, status: number, query = '', headers: Record<string, string> = {}): Attempt => ({
    route: 'GET /api/v1/model', what, status, ask: () => s.app.inject({ url: `/api/v1/model${query}`, headers: { authorization: `Bearer ${bearer}`, ...headers } }),
  });
  const run = (what: string, bearer: string, body: unknown, status: number, headers: Record<string, string> = {}): Attempt => ({
    route: 'POST /api/v1/executions', what, status, ask: () => send(s.app, bearer, body, headers),
  });
  const p = '/o/:org/p/:slug';
  return [
    ...get('/o/:org', 'list the projects', o),
    ...get(p, 'read the project', `${o}/p/shop`),
    ...get(p, 'filter its runs', `${o}/p/shop?env=${other.mark}&page=1`),
    ...get(p, "read a project only the other has, under one's own organization", `/o/${me.org}/p/${other.project}`),
    ...get(`${p}/e/:id`, 'read a run', `${o}/p/shop/e/ex-same`),
    ...get(`${p}/e/:id`, "read the other's run id under one's own project", `${mine}/e/${other.run}`),
    ...['report.html', 'results.json', 'junit.xml'].flatMap((file) => [
      ...get(`${p}/e/:id/${file}`, `download ${file}`, `${o}/p/shop/e/ex-same/${file}`),
      ...get(`${p}/e/:id/${file}`, `download ${file} of the other's run id under one's own project`, `${mine}/e/${other.run}/${file}`),
    ]),
    ...get(`${p}/s/:key`, 'read a story', `${o}/p/shop/s/${other.story}`),
    ...get(`${p}/s/:key`, "read the other's story under one's own project", `${mine}/s/${other.story}`),
    ...get(`${p}/trust`, 'read the test trust', `${o}/p/shop/trust`),
    ...get(`${p}/trust`, "read the test trust of a project only the other has, under one's own organization", `/o/${me.org}/p/${other.project}/trust`),
    ...get(`${p}/t/:case`, 'read a test case', `${o}/p/shop/t/case-${other.mark}`),
    ...get(`${p}/t/:case`, "read the other's test case under one's own project", `${mine}/t/case-${other.mark}`),
    form(`${p}/trust/ignore`, 'ignore a proposal', `${o}/p/shop/trust/ignore`, { kind: 'always_cancelled', subject: `case-${other.mark}`, reason: 'Planted' }),
    form(`${p}/trust/restore`, 'list an ignored proposal again', `${o}/p/shop/trust/restore`, { kind: 'always_cancelled', subject: `case-${other.mark}` }),
    form(`${p}/trust/restore`, "list the other's ignored proposal again under one's own project", `${mine}/trust/restore`, { kind: 'always_cancelled', subject: `case-${other.mark}` }),
    form('/organization', 'switch to the other organization', '/organization', { organization: other.org, next: `${o}/p/shop` }),
    form('/o/:org/projects', 'create a project', `${o}/projects`, { name: 'Planted', slug: 'planted' }),
    form('/o/:org/definition-token', 'store a DI Definition token', `${o}/definition-token`, { token: `dit_${'p'.repeat(43)}` }),
    form('/o/:org/definition-token/remove', 'remove the DI Definition token', `${o}/definition-token/remove`),
    form(`${p}/definition`, 'change the DI Definition workspace', `${o}/p/shop/definition`, { workspace: 'planted' }),
    form(`${p}/tokens`, 'create an upload token', `${o}/p/shop/tokens`, { label: 'Planted', days: '30' }),
    form(`${p}/tokens/:id/revoke`, 'revoke an upload token', `${o}/p/shop/tokens/${otherTokenId}/revoke`),
    form(`${p}/tokens/:id/revoke`, "revoke the other's token id under one's own project", `${mine}/tokens/${otherTokenId}/revoke`),
    form(`${p}/delete`, 'delete the project', `${o}/p/shop/delete`, { confirm: `shop ${other.mark}` }),
    // The header names nothing since step 6: the run goes to the sign-in's one organization, as its own run sent again.
    run('send with the sign-in, naming the other organization in the header', cli, runOf(me, 'ex-same'), 200, named),
    run("send with the sign-in to the other's project", cli, runOf(me, 'ex-same', other.project), 404),
    run("send with the upload token to the other's project", token, runOf(me, 'ex-same', other.project), 422, named),
    run('send with the upload token, naming the other organization in the body', token, { ...runOf(me, 'ex-same'), organization: other.org }, 400),
    run('send with the sign-in, naming the other organization in the body', cli, { ...runOf(me, 'ex-same'), organization: other.org }, 400),
    // Taken, as one's own run of the same id sent again; the other's stays (checked on the database below).
    run('send with the upload token, naming the other organization in the header', token, runOf(me, 'ex-same'), 200, named),
    model('ask for the model with the sign-in, naming the other organization in the header', cli, 200, '', named),
    model('ask for the model with the sign-in, the other organization in the address', cli, 200, `?organization=${other.org}`),
    model('ask for the model with the upload token, naming the other organization', token, 200, `?organization=${other.org}`, named),
  ];
}

test('no person or token of one organization reaches anything of another, on any route', { skip }, async (t) => {
  const s = await service();
  try {
    assert.deepEqual([...s.routes].sort(), Object.keys(ROUTES).sort(), 'every route is in ROUTES (see the comment at the top)');
    const filled = { acme: await fill(s, ACME), globex: await fill(s, GLOBEX) };

    for (const [me, other] of [[ACME, GLOBEX], [GLOBEX, ACME]] as const) {
      const token = filled[me.org as 'acme' | 'globex'].token;
      const otherTokenId = filled[other.org as 'acme' | 'globex'].tokenId;
      const people = { 'an admin of one organization': { [me.org]: ['admin'] }, 'a member of the other without a DI Quality role': { [me.org]: ['admin'], [other.org]: [] } };
      for (const [who, roles] of Object.entries(people)) {
        await t.test(`${who}: ${me.org} against ${other.org}`, async () => {
          const before = await everythingOf(s.pool, other.org);
          assert.ok(Object.values(before).every((rows) => rows.length > 0), 'the other organization has rows in every table');
          const person = await s.signIn(roles, `Person ${me.mark}`);
          const list = attempts(s, me, other, person, { cli: cliToken(roles, `Person ${me.mark}`), token, otherTokenId });
          assert.deepEqual([...new Set(list.map((a) => a.route))].sort(), Object.keys(ROUTES).filter((r) => ROUTES[r] === 'data').sort(), 'every route with data is tried');
          s.asked.length = 0;
          s.log.length = 0;
          for (const a of list) {
            const res = await a.ask();
            const what = `${a.route}: ${a.what}`;
            assert.equal(res.statusCode, a.status, what);
            assert.ok(!`${res.body}${JSON.stringify(res.headers)}`.includes(other.mark), `${what}: the answer holds the other organization's data`);
          }
          assert.ok(s.log.length >= list.length, 'the attempts are in the log');
          for (const trace of [other.org, other.mark, other.run, other.story, other.project]) {
            assert.ok(!s.log.join('').includes(trace), `the log names ${trace} of the other organization`);
          }
          // The same ids under one's own organization give one's own data, never the other's.
          for (const path of ['', '/p/shop', '/p/shop/e/ex-same', '/p/shop/e/ex-same/report.html', '/p/shop/e/ex-same/results.json', '/p/shop/e/ex-same/junit.xml', `/p/shop/s/${me.story}`]) {
            const res = await person.get(`/o/${me.org}${path}`);
            assert.equal(res.statusCode, 200, path);
            assert.ok(res.body.includes(me.mark), `${path}: one's own data`);
            assert.ok(!res.body.includes(other.mark), `${path}: the other organization's data`);
          }
          const filtered = await person.get(`/o/${me.org}/p/shop?env=${me.mark}`);
          assert.ok(filtered.body.includes('ex-same') && !filtered.body.includes(other.run));
          assert.ok(s.asked.length > 0);
          assert.deepEqual([...new Set(s.asked)], [me.org], "DI Definition, DI Identity and the model are asked about one's own organization only");
          assert.deepEqual(await everythingOf(s.pool, other.org), before, 'nothing of the other organization changed');
        });
      }
    }

    await t.test('a person with a role in both works in one at a time: nothing of the other until the switch, then nothing of the first', async () => {
      const roles = { acme: ['admin'], globex: ['admin'] };
      const person = await s.signIn(roles, 'Person of both');
      for (const [me, other] of [[ACME, GLOBEX], [GLOBEX, ACME]] as const) {
        const { token } = filled[me.org as 'acme' | 'globex'];
        const { tokenId: otherTokenId } = filled[other.org as 'acme' | 'globex'];
        const before = await everythingOf(s.pool, other.org);
        s.asked.length = 0;
        s.log.length = 0;
        const list = attempts(s, me, other, person, { cli: '', token, otherTokenId }).filter((a) => a.path && a.path !== '/organization');
        for (const a of list) {
          const res = await a.ask();
          const what = `${me.org}, ${a.route}: ${a.what}`;
          assert.equal(res.statusCode, a.path!.startsWith(`/o/${other.org}`) ? 409 : 404, what);
          const repeated = a.path!.replaceAll('&', '&amp;');
          assert.ok(!res.body.replaceAll(repeated, '').includes(other.mark), `${what}: the answer holds the other organization's data`);
        }
        assert.ok(!s.log.join('').includes(other.org), 'the log does not name it');
        assert.equal((await person.get(`/o/${me.org}/p/shop/e/ex-same`)).statusCode, 200);
        assert.deepEqual([...new Set(s.asked)], [me.org]);
        assert.deepEqual(await everythingOf(s.pool, other.org), before, 'nothing of the other organization changed');
        assert.equal((await person.form('/organization', { organization: other.org })).headers.location, `/o/${other.org}`);
      }
    });

    await t.test('an upload token sends runs and asks for the model; it opens no page', async () => {
      for (const path of ['/o/acme', '/o/acme/p/shop', '/o/globex/p/shop/e/ex-same/report.html']) {
        const res = await s.app.inject({ url: path, headers: { authorization: `Bearer ${filled.acme.token}` } });
        assert.deepEqual([res.statusCode, res.headers.location], [302, '/'], path);
      }
      assert.equal((await s.app.inject({ url: '/api/me', headers: { authorization: `Bearer ${filled.acme.token}` } })).statusCode, 401);
    });

    await t.test('deleting a project leaves the one with the same id in the other organization', async () => {
      const before = await everythingOf(s.pool, 'globex');
      assert.equal((await filled.acme.admin.form('/o/acme/p/shop/delete', { confirm: `shop ${ACME.mark}` })).statusCode, 303);
      assert.equal(await s.store.project('acme', 'shop'), null);
      assert.deepEqual(await everythingOf(s.pool, 'globex'), before);
    });
  } finally {
    await s.app.close();
    await s.pool.end();
  }
});

test('with one organization everything works without naming it', { skip }, async () => {
  const s = await service();
  try {
    const { admin, token } = await fill(s, ACME);
    assert.equal((await admin.get('/')).headers.location, '/o/acme');
    const home = await admin.get('/o/acme');
    assert.equal(home.statusCode, 200);
    assert.match(home.body, /<div class="dis-ws">/, 'the organization is shown, with nothing to choose');
    assert.doesNotMatch(home.body, /action="\/organization"/);
    for (const path of ['/p/shop', '/p/shop/e/ex-same', '/p/shop/e/ex-same/report.html', `/p/shop/s/${ACME.story}`]) {
      assert.equal((await admin.get(`/o/acme${path}`)).statusCode, 200, path);
    }
    const cli = cliToken({ acme: ['editor'] }, 'Editor');
    for (const bearer of [token, cli]) {
      const sent = await send(s.app, bearer, runOf(ACME, 'ex-again'));
      assert.ok([200, 201].includes(sent.statusCode));
      assert.deepEqual(sent.json(), { url: `${PUBLIC}/o/acme/p/shop/e/ex-again`, flaky: [] });
      const model = await s.app.inject({ url: '/api/v1/model', headers: { authorization: `Bearer ${bearer}` } });
      assert.equal(model.json().connection.organization, 'acme');
    }
  } finally {
    await s.app.close();
    await s.pool.end();
  }
});
