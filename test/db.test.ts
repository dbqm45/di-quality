import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPool } from '../src/db/pool.ts';
import { runMigrations } from '../src/db/migrate.ts';
import { parseUpload } from '../src/quality/model.ts';
import { runRetention, runRetentionLocked, RETENTION_LOCK } from '../src/quality/retention.ts';
import { ConflictError, memoryQualityStore, postgresQualityStore, type QualityStore } from '../src/quality/store.ts';
import { postgresSessionStore } from '../src/web/sessions.ts';
import { upload } from './quality-fixtures.ts';

// Runs against a real Postgres when TEST_DATABASE_URL is set (CI sets it); skipped otherwise. The store's rules are run
// on memory too, so the pages' tests and the service keep the same behaviour.
const url = process.env.TEST_DATABASE_URL;
const skip = !url && 'TEST_DATABASE_URL is not set';
const DAY = 86_400_000;

async function freshPool() {
  const pool = createPool({ databaseUrl: url!, databaseSsl: false });
  await pool.query('DROP TABLE IF EXISTS project_events, criterion_results, execution_files, executions, upload_tokens, projects, sessions, schema_migrations CASCADE');
  return pool;
}

test('migrations apply once and sessions are kept until they expire or end', { skip }, async () => {
  const pool = await freshPool();
  try {
    const [first, second] = await Promise.all([runMigrations(pool), runMigrations(pool)]);
    assert.deepEqual([...first!, ...second!], ['001_sessions.sql', '002_projects.sql']);
    const store = postgresSessionStore(pool);
    const now = new Date();
    const session = { sub: 's-1', name: 'Ola Nowak', roles: { acme: ['viewer'] }, csrf: 'c', expiresAt: new Date(now.getTime() + 60_000) };
    await store.save('old', { ...session, expiresAt: new Date(now.getTime() - 1000) });
    await store.save('h-1', session);
    assert.deepEqual(await store.get('h-1', now), session);
    assert.equal(await store.get('h-1', new Date(now.getTime() + 120_000)), null, 'expired');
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
    return store.saveExecution(grant, u.record, u.files, u.criteria, at);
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
});
