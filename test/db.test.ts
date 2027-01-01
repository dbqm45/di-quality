import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPool } from '../src/db/pool.ts';
import { MIGRATIONS, runMigrations } from '../src/db/migrate.ts';
import { parseUpload } from '../src/quality/model.ts';
import { runRetention, runRetentionLocked, RETENTION_LOCK } from '../src/quality/retention.ts';
import { ConflictError, memoryQualityStore, postgresQualityStore, type QualityStore } from '../src/quality/store.ts';
import { currentOrg, memorySessionStore, postgresSessionStore, type SessionStore } from '../src/web/sessions.ts';
import { results, upload } from './quality-fixtures.ts';

// Runs against a real Postgres when TEST_DATABASE_URL is set (CI sets it); skipped otherwise. The store's rules are run
// on memory too, so the pages' tests and the service keep the same behaviour.
const url = process.env.TEST_DATABASE_URL;
const skip = !url && 'TEST_DATABASE_URL is not set';
const DAY = 86_400_000;

async function freshPool() {
  const pool = createPool({ databaseUrl: url!, databaseSsl: false });
  await pool.query('DROP TABLE IF EXISTS trust_ignores, test_results, definition_tokens, project_events, criterion_results, execution_files, executions, upload_tokens, projects, sessions, schema_migrations CASCADE');
  return pool;
}

test('migrations apply once and sessions are kept until they expire or end', { skip }, async () => {
  const pool = await freshPool();
  try {
    const [first, second] = await Promise.all([runMigrations(pool), runMigrations(pool)]);
    assert.deepEqual([...first!, ...second!], ['001_sessions.sql', '002_projects.sql', '003_definition_workspace.sql', '004_session_organization.sql', '005_definition_token.sql', '006_test_results.sql', '007_trust_ignores.sql']);
    const store = postgresSessionStore(pool);
    const now = new Date();
    const session = { sub: 's-1', name: 'Ola Nowak', roles: { acme: ['viewer'], globex: ['editor'] }, organization: 'acme', csrf: 'c', expiresAt: new Date(now.getTime() + 60_000) };
    await store.save('old', { ...session, expiresAt: new Date(now.getTime() - 1000) });
    await store.save('h-1', session);
    assert.deepEqual(await store.get('h-1', now), session);
    assert.equal(await store.get('h-1', new Date(now.getTime() + 120_000)), null, 'expired');
    await store.save('h-2', session);
    await store.choose('h-1', 'globex');
    assert.deepEqual(await store.get('h-1', now), { ...session, organization: 'globex' });
    assert.equal((await store.get('h-2', now))!.organization, 'acme', "another browser's session stays");
    // As versions up to 0.1.7 write it, also after a rollback: no organization chosen yet.
    await pool.query("INSERT INTO sessions (id_hash, sub, name, roles, csrf, expires_at) VALUES ('h-2b', 's-1', 'Ola Nowak', $1, 'c', $2)", [JSON.stringify(session.roles), session.expiresAt]);
    const earlier = (await store.get('h-2b', now))!;
    assert.equal(earlier.organization, null);
    assert.equal(currentOrg(earlier), 'acme');
    await store.end('h-2');
    await store.end('h-2b');
    const { rows } = await pool.query('SELECT id_hash FROM sessions ORDER BY id_hash');
    assert.deepEqual(rows, [{ id_hash: 'h-1' }], 'an expired session goes when a new one starts');
    await store.end('h-1');
    assert.equal(await store.get('h-1', now), null);
  } finally {
    await pool.end();
  }
});

/** The same story on any store: projects, tokens, runs replaced, retention keeping each environment's newest, removal. */
async function storeRules(store: QualityStore, count: (table: string) => Promise<number>) {
  const t0 = new Date('2026-09-01T10:00:00Z');
  const p = await store.createProject({ organization: 'acme', slug: 'shop', name: 'Shop', createdBy: 'Ola' }, t0);
  await store.createProject({ organization: 'globex', slug: 'shop', name: 'Shop', createdBy: 'Jan' }, t0);
  await assert.rejects(store.createProject({ organization: 'acme', slug: 'shop', name: 'Again', createdBy: 'Ola' }, t0), ConflictError);
  assert.deepEqual((await store.projects('acme')).map((x) => [x.slug, x.executions, x.lastUploadAt]), [['shop', 0, null]]);

  for (let i = 0; i < 10; i++) await store.createToken(p.id, { hash: `h${i}`, label: `CI ${i}`, createdBy: 'Ola', expiresAt: new Date(t0.getTime() + DAY) }, t0);
  await assert.rejects(store.createToken(p.id, { hash: 'h10', label: 'one more', createdBy: 'Ola', expiresAt: new Date(t0.getTime() + DAY) }, t0), ConflictError);
  const [newest] = await store.tokens(p.id);
  assert.equal(newest!.label, 'CI 9');
  assert.ok(await store.revokeToken(p.id, newest!.id, 'Ola', t0));
  assert.equal(await store.revokeToken(p.id, newest!.id, 'Ola', t0), false);
  assert.equal(await store.tokenGrant('h9', t0), null, 'revoked');
  assert.equal(await store.tokenGrant('h1', new Date(t0.getTime() + 2 * DAY)), null, 'expired');
  const grant = (await store.tokenGrant('h1', t0))!;
  assert.deepEqual(grant.project, { id: p.id, organization: 'acme', slug: 'shop' });

  const save = (over: Parameters<typeof upload>[0], at: Date) => {
    const u = parseUpload(upload(over));
    return store.saveExecution(grant, u.record, u.files, u.criteria, u.cases, at);
  };
  assert.equal(await save({ id: 'old-qa' }, t0), true);
  assert.equal(await save({ id: 'old-qa', status: 'passed' }, t0), false, 'sent again: replaced');
  await save({ id: 'old-qa-2', finished: '2026-12-14T11:00:00Z' }, new Date(t0.getTime() + 1000));
  await save({ id: 'only-prod', environment: 'prod' }, t0);
  await save({ id: 'new-qa', finished: '2026-12-15T09:00:00Z', tags: ['PAY-124:AC-10', 'PAY-124:AC-2'] }, new Date(t0.getTime() + 100 * DAY));
  const listed = await store.projects('acme');
  assert.equal(listed[0]!.executions, 4);
  assert.deepEqual(listed[0]!.lastUploadAt, new Date(t0.getTime() + 100 * DAY));
  assert.equal(await count('execution_files'), 12);
  assert.equal(await count('criterion_results'), 10);

  // Runs: the latest finished first, a tie by id; narrowed to an environment, in pages; one run, its files, its criteria.
  const ids = async (q: { environment?: string; offset?: number; limit?: number } = {}) =>
    (await store.runs(p.id, { offset: 0, limit: 50, ...q })).map((r) => r.id);
  assert.deepEqual(await ids(), ['new-qa', 'old-qa-2', 'only-prod', 'old-qa']);
  assert.deepEqual(await ids({ environment: 'qa' }), ['new-qa', 'old-qa-2', 'old-qa']);
  assert.deepEqual(await ids({ environment: 'qa', offset: 1, limit: 1 }), ['old-qa-2']);
  assert.deepEqual(await ids({ environment: 'stage' }), []);
  assert.deepEqual(await store.environments(p.id), ['prod', 'qa']);
  const one = (await store.run(p.id, 'old-qa'))!;
  assert.equal(one.status, 'passed', 'the replacing copy');
  assert.equal(one.scenario, 'Successful login');
  assert.deepEqual(one.uploadedAt, t0);
  const globex = (await store.project('globex', 'shop'))!;
  assert.equal(await store.run(globex.id, 'old-qa'), null, "another project's id is not this run");
  assert.equal(await store.run(p.id, 'nope'), null);
  assert.match(String(await store.runFile(p.id, 'new-qa', 'report.html')), /<h1>Report<\/h1>/);
  assert.equal(String(await store.runFile(p.id, 'new-qa', 'junit.xml')), '<testsuites/>');
  assert.equal(await store.runFile(globex.id, 'new-qa', 'report.html'), null);
  assert.deepEqual((await store.runCriteria(p.id, 'new-qa')).map((c) => `${c.criterion} ${c.testCase} ${c.status}`), [
    'AC-2 login.ok passed', 'AC-2 login.wrong-password failed', 'AC-10 login.ok passed', 'AC-10 login.wrong-password failed',
  ]);
  assert.deepEqual(await store.runCriteria(globex.id, 'new-qa'), []);

  // Stories (step Q4): the keys the runs name, the latest run first; the newest run per environment and criterion.
  assert.deepEqual((await store.stories(p.id, 10)).map((x) => [x.key, x.runs]), [['PAY-124', 4], ['PAY-125', 4]]);
  assert.deepEqual((await store.stories(p.id, 1)).map((x) => x.key), ['PAY-124'], 'a tie on time goes by key');
  assert.deepEqual(await store.stories(globex.id, 10), []);
  assert.deepEqual((await store.storyRuns(p.id, 'PAY-124', 2)).map((r) => r.id), ['new-qa', 'old-qa-2']);
  assert.deepEqual(await store.storyRuns(p.id, 'PAY-999', 5), []);
  const coverage = (await store.storyCoverage(p.id, 'PAY-124')).map((c) => `${c.environment} ${c.criterion} ${c.runId} ${c.cases.map((x) => `${x.testCase}=${x.status}`).join(',')}`);
  assert.deepEqual(coverage, [
    'prod AC-2 only-prod login.ok=passed,login.wrong-password=failed',
    'qa AC-2 new-qa login.ok=passed,login.wrong-password=failed',
    'qa AC-10 new-qa login.ok=passed,login.wrong-password=failed',
  ], 'qa AC-2 from new-qa, not the older old-qa-2; AC-2 before AC-10');
  assert.deepEqual(await store.storyCoverage(globex.id, 'PAY-124'), []);
  assert.equal((await store.project('acme', 'shop'))!.definitionWorkspace, 'default');
  await store.setDefinitionWorkspace(p.id, 'payments', 'Ola', t0);
  assert.equal((await store.project('acme', 'shop'))!.definitionWorkspace, 'payments');
  assert.equal((await store.project('globex', 'shop'))!.definitionWorkspace, 'default');
  assert.ok((await store.events(p.id, 50)).some((e) => e.kind === 'definition_workspace_set' && e.subject === 'payments' && e.actor === 'Ola'));

  assert.ok((await store.tokens(p.id)).find((t) => t.label === 'CI 1')!.lastUsedAt);

  // 90 days after the last run: the two old qa runs go; the newest qa run and prod's only run stay, however old.
  assert.equal(await runRetention(store, 90, new Date(t0.getTime() + 100 * DAY)), 2);
  assert.equal((await store.projects('acme'))[0]!.executions, 2);
  assert.equal(await count('execution_files'), 6);
  const kinds = (await store.events(p.id, 50)).map((e) => e.kind);
  assert.equal(kinds.at(-1), 'project_created');
  assert.ok(kinds.includes('token_revoked'));

  await store.deleteProject(p.id);
  assert.equal(await store.project('acme', 'shop'), null);
  assert.equal(await count('execution_files'), 0);
  assert.equal(await store.tokenGrant('h1', t0), null);
  assert.equal((await store.projects('globex')).length, 1, 'the same id in another organization stays');
}

/** A cancelled test case is kept with its criterion; a criterion only an older run names keeps that run; a person's run. */
async function storyRules(store: QualityStore) {
  const t0 = new Date('2026-09-01T10:00:00Z');
  const p = await store.createProject({ organization: 'acme', slug: 'cart', name: 'Cart', createdBy: 'Ola' }, t0);
  await store.createToken(p.id, { hash: 'cart-1', label: 'CI', createdBy: 'Ola', expiresAt: new Date(t0.getTime() + DAY) }, t0);
  const grant = (await store.tokenGrant('cart-1', t0))!;
  const save = (over: Parameters<typeof upload>[0]) => {
    const u = parseUpload(upload({ project: 'cart', ...over }));
    return store.saveExecution(grant, u.record, u.files, u.criteria, u.cases, t0);
  };
  await save({ id: 'a', finished: '2026-12-01T09:00:00Z', tags: ['CART-7:AC-1', 'CART-7:AC-3'] });
  await save({ id: 'b', finished: '2026-12-02T09:00:00Z', tags: ['CART-7:AC-1'], cases: [{ id: 'cart.later', status: 'cancelled' }] });
  assert.deepEqual((await store.storyCoverage(p.id, 'CART-7')).map((c) => `${c.criterion} ${c.runId} ${c.cases.map((x) => x.status).join(',')}`), [
    'AC-1 b cancelled', 'AC-3 a passed,failed',
  ]);
  assert.deepEqual((await store.stories(p.id, 10)).map((x) => [x.key, x.runs]), [['CART-7', 2], ['PAY-125', 2]]);
  // A run sent by a person (qa login): no token, their name in the history, the project's token untouched.
  const u = parseUpload(upload({ project: 'cart', id: 'c' }));
  assert.equal(await store.saveExecution({ project: grant.project, tokenId: null, person: 'Jan Kowalski' }, u.record, u.files, u.criteria, u.cases, t0), true);
  const [event] = await store.events(p.id, 1);
  assert.deepEqual([event!.kind, event!.actor, event!.subject], ['execution_received', 'Jan Kowalski', 'c']);
  assert.equal((await store.project('acme', 'cart'))!.executions, 3);
}

test('the Postgres store keeps the rules', { skip }, async () => {
  const pool = await freshPool();
  try {
    await runMigrations(pool);
    const store = postgresQualityStore(pool);
    await storeRules(store, async (table) => Number((await pool.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n));
    // Retention under the lock: a second instance holding it makes this one skip.
    const other = await pool.connect();
    try {
      await other.query('SELECT pg_advisory_lock($1)', [RETENTION_LOCK]);
      assert.equal(await runRetentionLocked(pool, store, 90, new Date()), null);
      await other.query('SELECT pg_advisory_unlock($1)', [RETENTION_LOCK]);
      assert.equal(await runRetentionLocked(pool, store, 90, new Date()), 0);
    } finally {
      other.release();
    }
    await storyRules(store);
    await definitionTokenRules(store);
    await trustRules(store);
    await organizationRemovalRules(store);
    await sessionRemovalRules(postgresSessionStore(pool));
  } finally {
    await pool.end();
  }
});

test('the memory store keeps the same rules', async () => {
  const store = memoryQualityStore();
  await storeRules(store, async (table) => {
    if (table === 'execution_files') return store.executions.reduce((n, e) => n + e.files.length, 0);
    return store.executions.reduce((n, e) => n + e.criteria.length, 0);
  });
  await storyRules(store);
  await definitionTokenRules(store);
  await trustRules(store);
  await organizationRemovalRules(store);
  await sessionRemovalRules(memorySessionStore());
});

/** The operator's removal of an organization: its projects with everything in them and its token; others stay. */
async function organizationRemovalRules(store: QualityStore) {
  const at = new Date('2026-12-28T10:00:00.000Z');
  const mine = await store.createProject({ organization: 'initech', slug: 'shop', name: 'Shop', createdBy: 'Ola' }, at);
  await store.createProject({ organization: 'initech', slug: 'api', name: 'API', createdBy: 'Ola' }, at);
  const kept = await store.createProject({ organization: 'umbrella', slug: 'shop', name: 'Shop', createdBy: 'Jan' }, at);
  for (const project of [mine, kept]) {
    await store.createToken(project.id, { hash: `rm-${project.id}`, label: 'CI', createdBy: 'Ola', expiresAt: new Date(at.getTime() + DAY) }, at);
    const grant = (await store.tokenGrant(`rm-${project.id}`, at))!;
    const u = parseUpload(upload({ id: 'rm-run' }));
    await store.saveExecution(grant, u.record, u.files, u.criteria, u.cases, at);
    await store.ignoreProposal(project.id, { kind: 'always_cancelled', subject: 'login.ok', reason: 'flaky', ignoredBy: 'Ola' }, at);
    await store.setDefinitionToken(project === mine ? 'initech' : 'umbrella', 'v1.a.b.c', 'Ola', at);
  }
  // Events: two projects created, a token, a run received, a proposal ignored.
  const expected = { projects: 2, tokens: 1, executions: 1, events: 5, definitionTokens: 1 };
  assert.deepEqual(await store.deleteOrganization('initech', true), expected);
  assert.equal((await store.projects('initech')).length, 2, 'a dry run deletes nothing');
  assert.deepEqual(await store.deleteOrganization('initech', false), expected);
  assert.deepEqual(await store.projects('initech'), []);
  assert.equal(await store.definitionToken('initech'), null);
  assert.equal(await store.tokenGrant(`rm-${mine.id}`, at), null, "the organization's upload token stops working");
  assert.equal(await store.run(mine.id, 'rm-run'), null);
  assert.equal((await store.run(kept.id, 'rm-run'))!.id, 'rm-run', "another organization's run stays");
  assert.equal((await store.ignores(kept.id)).length, 1);
  assert.notEqual(await store.definitionToken('umbrella'), null);
  assert.deepEqual(await store.deleteOrganization('initech', false), { projects: 0, tokens: 0, executions: 0, events: 0, definitionTokens: 0 }, 'again: nothing');
}

/** Sessions: one with roles only in the organization ends, one with others loses them, others are untouched. */
async function sessionRemovalRules(sessions: SessionStore) {
  const expiresAt = new Date(Date.now() + 60_000);
  const base = { sub: 's', name: 'N', csrf: 'c', expiresAt };
  await sessions.save('rm-only', { ...base, roles: { initech: ['admin'] }, organization: 'initech' });
  await sessions.save('rm-both', { ...base, roles: { initech: ['viewer'], umbrella: ['editor'] }, organization: 'initech' });
  await sessions.save('rm-other', { ...base, roles: { umbrella: ['viewer'] }, organization: null });
  assert.deepEqual(await sessions.removeOrganization('initech', true), { sessionsEnded: 1, sessionsNarrowed: 1 });
  assert.notEqual(await sessions.get('rm-only', new Date()), null, 'a dry run ends nothing');
  assert.deepEqual(await sessions.removeOrganization('initech', false), { sessionsEnded: 1, sessionsNarrowed: 1 });
  assert.equal(await sessions.get('rm-only', new Date()), null);
  const both = (await sessions.get('rm-both', new Date()))!;
  assert.deepEqual([both.roles, both.organization, currentOrg(both)], [{ umbrella: ['editor'] }, null, 'umbrella']);
  assert.deepEqual((await sessions.get('rm-other', new Date()))!.roles, { umbrella: ['viewer'] });
  assert.deepEqual(await sessions.removeOrganization('initech', false), { sessionsEnded: 0, sessionsNarrowed: 0 });
}

/** An organization's sealed DI Definition token: one per organization, replaced in place, removed on its own. */
async function definitionTokenRules(store: QualityStore) {
  const at = new Date('2026-12-25T10:00:00.000Z');
  assert.equal(await store.definitionToken('acme'), null);
  await store.setDefinitionToken('acme', 'v1.a.b.c', 'Ola', at);
  await store.setDefinitionToken('globex', 'v1.g.g.g', 'Gil', at);
  await store.setDefinitionToken('acme', 'v1.d.e.f', 'Ala', new Date(at.getTime() + 1000));
  assert.deepEqual(await store.definitionToken('acme'), { sealed: 'v1.d.e.f', setBy: 'Ala', setAt: new Date(at.getTime() + 1000) });
  assert.equal(await store.removeDefinitionToken('acme'), true);
  assert.equal(await store.removeDefinitionToken('acme'), false);
  assert.equal(await store.definitionToken('acme'), null);
  assert.equal((await store.definitionToken('globex'))!.sealed, 'v1.g.g.g');
}

/** DV8: a run's test cases are kept with it, replaced when it is sent again, and read back for the trust rules. */
async function trustRules(store: QualityStore) {
  const t0 = new Date('2026-12-20T10:00:00.000Z');
  const p = await store.createProject({ organization: 'acme', slug: 'trust', name: 'Trust', createdBy: 'Ola' }, t0);
  const grant = { project: { id: p.id, organization: 'acme', slug: 'trust' }, tokenId: null, person: 'Ola' };
  const save = (id: string, status: string, at: Date, environment = 'qa') => {
    const u = parseUpload(upload({ project: 'trust', id, environment, cases: [{ id: 'login.ok', status, hash: 'h1', classification: status === 'failed' ? 'application_bug' : undefined, durationMs: 40 }] }));
    return store.saveExecution(grant, u.record, u.files, u.criteria, u.cases, at);
  };
  await save('t-old', 'passed', new Date(t0.getTime() - 40 * DAY));
  await save('t-1', 'passed', t0);
  await save('t-2', 'failed', new Date(t0.getTime() + 1000), 'prod');
  await save('t-2', 'failed', new Date(t0.getTime() + 2000));
  const data = await store.trustData(p.id, new Date(t0.getTime() - DAY));
  const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
  assert.deepEqual([...data.runs].sort(byId), [
    { id: 't-1', environment: 'qa', status: 'failed', uploadedAt: t0 },
    { id: 't-2', environment: 'qa', status: 'failed', uploadedAt: new Date(t0.getTime() + 2000) },
  ]);
  assert.deepEqual([...data.cases].sort((a, b) => (a.runId < b.runId ? -1 : 1)), [
    { runId: 't-1', uploadedAt: t0, environment: 'qa', commit: 'abc1234', testCase: 'login.ok', stepsHash: 'h1', status: 'passed', classification: null, durationMs: 40 },
    { runId: 't-2', uploadedAt: new Date(t0.getTime() + 2000), environment: 'qa', commit: 'abc1234', testCase: 'login.ok', stepsHash: 'h1', status: 'failed', classification: 'application_bug', durationMs: 40 },
  ], 'sent again: its cases replaced, the run older than the window left out');
  const narrow = await store.trustData(p.id, new Date(t0.getTime() - DAY), { environment: 'qa', testCases: ['other.case'] });
  assert.equal(narrow.runs.length, 2);
  assert.deepEqual(narrow.cases, [], 'only the named test cases');
  assert.deepEqual((await store.trustData(p.id, new Date(t0.getTime() - DAY), { environment: 'prod', testCases: ['login.ok'] })).runs, []);
  assert.equal((await store.run(p.id, 't-1'))!.rerunOf, null);

  // Decision 4: an ignored proposal keeps who, when and why; ignoring again replaces the reason; each is in the history.
  const later = new Date(t0.getTime() + 60_000);
  assert.deepEqual(await store.ignores(p.id), []);
  await store.ignoreProposal(p.id, { kind: 'always_cancelled', subject: 'late.step', reason: 'Nightly only', ignoredBy: 'Ola' }, t0);
  await store.ignoreProposal(p.id, { kind: 'duplicate', subject: 'h1', reason: 'On purpose', ignoredBy: 'Ala' }, t0);
  await store.ignoreProposal(p.id, { kind: 'always_cancelled', subject: 'late.step', reason: 'Runs at night', ignoredBy: 'Ala' }, later);
  assert.deepEqual(await store.ignores(p.id), [
    { kind: 'always_cancelled', subject: 'late.step', reason: 'Runs at night', ignoredBy: 'Ala', ignoredAt: later },
    { kind: 'duplicate', subject: 'h1', reason: 'On purpose', ignoredBy: 'Ala', ignoredAt: t0 },
  ]);
  const other = await store.createProject({ organization: 'globex', slug: 'trust', name: 'Trust', createdBy: 'Gil' }, t0);
  assert.deepEqual(await store.ignores(other.id), [], "another project's ignores are its own");
  assert.equal(await store.restoreProposal(other.id, 'duplicate', 'h1', 'Gil', later), false);
  assert.equal(await store.restoreProposal(p.id, 'duplicate', 'h1', 'Ola', later), true);
  assert.equal(await store.restoreProposal(p.id, 'duplicate', 'h1', 'Ola', later), false);
  assert.deepEqual((await store.ignores(p.id)).map((i) => i.subject), ['late.step']);
  const events = (await store.events(p.id, 50)).filter((e) => e.kind.startsWith('proposal_'));
  assert.deepEqual(events.map((e) => [e.kind, e.actor, e.subject]).sort(), [
    ['proposal_ignored', 'Ala', 'h1'], ['proposal_ignored', 'Ala', 'late.step'], ['proposal_ignored', 'Ola', 'late.step'], ['proposal_restored', 'Ola', 'h1'],
  ].sort());
}

test('migration 006 fills the test cases of the runs already kept from their results.json', { skip }, async () => {
  const pool = await freshPool();
  const dir = mkdtempSync(join(tmpdir(), 'dq-migrations-'));
  try {
    for (const f of readdirSync(MIGRATIONS).filter((f) => f < '006')) cpSync(new URL(f, MIGRATIONS), join(dir, f));
    await runMigrations(pool, pathToFileURL(`${dir}/`));
    const { rows } = await pool.query<{ id: string }>("INSERT INTO projects (organization, slug, name, created_by) VALUES ('acme', 'old', 'Old', 'Ola') RETURNING id");
    const projectId = rows[0]!.id;
    const kept = results({ id: 'ex-old', project: 'old', cases: [
      { id: 'login.ok', status: 'passed', hash: 'sha256:aa', durationMs: 12.4 },
      { id: 'login.bad', status: 'failed', classification: 'application_bug' },
    ] }) as Record<string, any>;
    kept.results.push({ test_case_id: 'Not Valid', status: 'passed' }, { test_case_id: 'login.str', status: 'passed', duration_ms: 'slow' }, 'junk');
    kept.execution.rerun_of = 'ex-first';
    await pool.query(
      `INSERT INTO executions (project_id, id, status, environment, total, passed, failed, errored, skipped) VALUES ($1, 'ex-old', 'failed', 'qa', 2, 1, 1, 0, 0)`,
      [projectId],
    );
    const bytes = Buffer.from(JSON.stringify(kept));
    await pool.query("INSERT INTO execution_files (project_id, execution_id, name, bytes, sha256, size) VALUES ($1, 'ex-old', 'results.json', $2, 'x', $3)", [projectId, bytes, bytes.length]);
    assert.deepEqual(await runMigrations(pool), ['006_test_results.sql', '007_trust_ignores.sql']);
    const { rows: cases } = await pool.query('SELECT test_case, status, classification, duration_ms, steps_hash FROM test_results ORDER BY test_case');
    assert.deepEqual(cases, [
      { test_case: 'login.bad', status: 'failed', classification: 'application_bug', duration_ms: '10', steps_hash: null },
      { test_case: 'login.ok', status: 'passed', classification: null, duration_ms: '12', steps_hash: 'sha256:aa' },
      { test_case: 'login.str', status: 'passed', classification: null, duration_ms: null, steps_hash: null },
    ]);
    assert.equal((await pool.query("SELECT rerun_of FROM executions WHERE id = 'ex-old'")).rows[0].rerun_of, 'ex-first');
    await pool.query("DELETE FROM executions WHERE id = 'ex-old'");
    assert.equal(Number((await pool.query('SELECT count(*) AS n FROM test_results')).rows[0].n), 0, 'the cases go with their run');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await pool.end();
  }
});
