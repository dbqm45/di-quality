import type pg from 'pg';
import type { QualityStore } from './store.ts';

/**
 * Retention (decision Q-3): runs uploaded more than `days` ago go once a day, except each project and environment's
 * newest, which stays however old it is. Several instances of the service share the job through a Postgres advisory
 * lock; the one that does not get it skips the day.
 */
export const RETENTION_LOCK = 731_002;
export const DAY_MS = 24 * 60 * 60 * 1000;

export async function runRetention(store: QualityStore, days: number, now: Date): Promise<number> {
  return store.removeOldExecutions(new Date(now.getTime() - days * DAY_MS));
}

/** Runs retention under the advisory lock; null when another instance holds it. */
export async function runRetentionLocked(pool: pg.Pool, store: QualityStore, days: number, now: Date): Promise<number | null> {
  const client = await pool.connect();
  try {
    const { rows } = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [RETENTION_LOCK]);
    if (!rows[0]?.ok) return null;
    try {
      return await runRetention(store, days, now);
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [RETENTION_LOCK]).catch(() => {});
    }
  } finally {
    client.release();
  }
}
