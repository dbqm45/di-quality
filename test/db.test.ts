import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPool } from '../src/db/pool.ts';
import { runMigrations } from '../src/db/migrate.ts';
import { postgresSessionStore } from '../src/web/sessions.ts';

// Runs against a real Postgres when TEST_DATABASE_URL is set (CI sets it); skipped otherwise.
const url = process.env.TEST_DATABASE_URL;

test('migrations apply once and sessions are kept until they expire or end', { skip: !url && 'TEST_DATABASE_URL is not set' }, async () => {
  const pool = createPool({ databaseUrl: url!, databaseSsl: false });
  try {
    await pool.query('DROP TABLE IF EXISTS sessions, schema_migrations');
    const [first, second] = await Promise.all([runMigrations(pool), runMigrations(pool)]);
    assert.deepEqual([...first!, ...second!], ['001_sessions.sql']);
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
