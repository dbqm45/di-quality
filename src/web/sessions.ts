import type pg from 'pg';

/**
 * A person signed in through the suite in a browser. `roles` holds DI Quality's roles in each organization where the
 * access token gave at least one (viewer, editor, admin); an organization without them is not listed, so it is never
 * shown. The session ends after SESSION_TTL_MS or at sign-out; a change of roles in the suite counts at the next
 * sign-in.
 */
export interface Session {
  sub: string;
  name: string;
  roles: Record<string, string[]>;
  /** The organization the person chose to work in; null before any choice. Read it through currentOrg(). */
  organization: string | null;
  /** The token every form of this session sends back (sign-out, switching the organization, changes). */
  csrf: string;
  expiresAt: Date;
}

/**
 * The organization the person works in now: the chosen one, or the first by name when none was chosen or the choice is
 * not among the session's roles. Every page and check goes by it.
 */
export const currentOrg = (s: Session): string | undefined =>
  s.organization !== null && Object.hasOwn(s.roles, s.organization) ? s.organization : Object.keys(s.roles).sort()[0];

export interface SessionStore {
  save(idHash: string, session: Session): Promise<void>;
  /** The session, or null when there is none or it has expired. */
  get(idHash: string, now: Date): Promise<Session | null>;
  /** The organization this session works in from now on; the caller checks that it is among its roles. */
  choose(idHash: string, organization: string): Promise<void>;
  end(idHash: string): Promise<void>;
  /**
   * Takes an organization out of every session (the suite operator's removal of an organization): a session with roles
   * only there ends, any other loses them; with `dryRun` only counts.
   */
  removeOrganization(organization: string, dryRun: boolean): Promise<{ sessionsEnded: number; sessionsNarrowed: number }>;
}

export function memorySessionStore(): SessionStore & { sessions: Map<string, Session> } {
  const sessions = new Map<string, Session>();
  return {
    sessions,
    async save(idHash, session) {
      sessions.set(idHash, session);
    },
    async get(idHash, now) {
      const s = sessions.get(idHash);
      return s && s.expiresAt > now ? s : null;
    },
    async choose(idHash, organization) {
      const s = sessions.get(idHash);
      if (s) sessions.set(idHash, { ...s, organization });
    },
    async end(idHash) {
      sessions.delete(idHash);
    },
    async removeOrganization(organization, dryRun) {
      let sessionsEnded = 0;
      let sessionsNarrowed = 0;
      for (const [idHash, s] of [...sessions]) {
        if (!Object.hasOwn(s.roles, organization)) continue;
        const { [organization]: _gone, ...roles } = s.roles;
        if (Object.keys(roles).length === 0) {
          sessionsEnded++;
          if (!dryRun) sessions.delete(idHash);
        } else {
          sessionsNarrowed++;
          if (!dryRun) sessions.set(idHash, { ...s, roles, organization: s.organization === organization ? null : s.organization });
        }
      }
      return { sessionsEnded, sessionsNarrowed };
    },
  };
}

interface Row {
  sub: string;
  name: string;
  roles: Record<string, string[]>;
  organization: string | null;
  csrf: string;
  expires_at: Date;
}

export function postgresSessionStore(pool: pg.Pool): SessionStore {
  return {
    async save(idHash, s) {
      // Expired sessions go when a new one starts, so the table never grows past the people signed in lately.
      await pool.query('DELETE FROM sessions WHERE expires_at < now()');
      await pool.query('INSERT INTO sessions (id_hash, sub, name, roles, organization, csrf, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
        idHash, s.sub, s.name, JSON.stringify(s.roles), s.organization, s.csrf, s.expiresAt,
      ]);
    },
    async get(idHash, now) {
      const { rows } = await pool.query<Row>('SELECT sub, name, roles, organization, csrf, expires_at FROM sessions WHERE id_hash = $1 AND expires_at > $2', [idHash, now]);
      const r = rows[0];
      return r ? { sub: r.sub, name: r.name, roles: r.roles, organization: r.organization, csrf: r.csrf, expiresAt: r.expires_at } : null;
    },
    async choose(idHash, organization) {
      await pool.query('UPDATE sessions SET organization = $2 WHERE id_hash = $1', [idHash, organization]);
    },
    async end(idHash) {
      await pool.query('DELETE FROM sessions WHERE id_hash = $1', [idHash]);
    },
    async removeOrganization(organization, dryRun) {
      const { rows } = await pool.query<{ ended: string; narrowed: string }>(
        `SELECT count(*) FILTER (WHERE roles - $1 = '{}'::jsonb) AS ended, count(*) FILTER (WHERE roles - $1 <> '{}'::jsonb) AS narrowed
         FROM sessions WHERE roles ? $1`,
        [organization],
      );
      const counts = { sessionsEnded: Number(rows[0]!.ended), sessionsNarrowed: Number(rows[0]!.narrowed) };
      if (dryRun) return counts;
      await pool.query(`DELETE FROM sessions WHERE roles ? $1 AND roles - $1 = '{}'::jsonb`, [organization]);
      await pool.query(
        `UPDATE sessions SET roles = roles - $1, organization = CASE WHEN organization = $1 THEN NULL ELSE organization END WHERE roles ? $1`,
        [organization],
      );
      return counts;
    },
  };
}
