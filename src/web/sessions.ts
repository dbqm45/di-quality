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
  /** The token every form of this session sends back (sign-out). */
  csrf: string;
  expiresAt: Date;
}

export interface SessionStore {
  save(idHash: string, session: Session): Promise<void>;
  /** The session, or null when there is none or it has expired. */
  get(idHash: string, now: Date): Promise<Session | null>;
  end(idHash: string): Promise<void>;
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
    async end(idHash) {
      sessions.delete(idHash);
    },
  };
}

interface Row {
  sub: string;
  name: string;
  roles: Record<string, string[]>;
  csrf: string;
  expires_at: Date;
}

export function postgresSessionStore(pool: pg.Pool): SessionStore {
  return {
    async save(idHash, s) {
      // Expired sessions go when a new one starts, so the table never grows past the people signed in lately.
      await pool.query('DELETE FROM sessions WHERE expires_at < now()');
      await pool.query('INSERT INTO sessions (id_hash, sub, name, roles, csrf, expires_at) VALUES ($1, $2, $3, $4, $5, $6)', [
        idHash, s.sub, s.name, JSON.stringify(s.roles), s.csrf, s.expiresAt,
      ]);
    },
    async get(idHash, now) {
      const { rows } = await pool.query<Row>('SELECT sub, name, roles, csrf, expires_at FROM sessions WHERE id_hash = $1 AND expires_at > $2', [idHash, now]);
      const r = rows[0];
      return r ? { sub: r.sub, name: r.name, roles: r.roles, csrf: r.csrf, expiresAt: r.expires_at } : null;
    },
    async end(idHash) {
      await pool.query('DELETE FROM sessions WHERE id_hash = $1', [idHash]);
    },
  };
}
