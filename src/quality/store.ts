import { createHash } from 'node:crypto';
import type pg from 'pg';
import { MAX_ACTIVE_TOKENS, type CaseResult, type CriterionResult, type ExecutionRecord } from './model.ts';
import type { CaseObservation, ProposalKind, RunBrief } from './trust.ts';

/**
 * Where projects, their upload tokens and their runs live: Postgres in the service (migration 002), memory in the tests
 * of the pages and in browser-test/. Both keep the same rules: a slug once per organization, at most MAX_ACTIVE_TOKENS
 * working tokens per project, a run sent again replaces itself, and retention keeps each project and environment's
 * newest run.
 */

export interface Project {
  id: number;
  organization: string;
  slug: string;
  name: string;
  createdBy: string;
  createdAt: Date;
  executions: number;
  lastUploadAt: Date | null;
  /** The DI Definition workspace its stories are read from (`default` unless an editor set another). */
  definitionWorkspace: string;
}

/** A story the project's runs name (a `@KEY` or `@KEY:AC-n` tag, or the run's items). */
export interface StorySummary {
  key: string;
  runs: number;
  lastRunAt: Date;
}

/** The newest run in one environment that names one criterion of a story, with its test cases for it. */
export interface CriterionCoverage {
  environment: string;
  criterion: string;
  runId: string;
  runAt: Date;
  cases: { testCase: string; status: string }[];
}

export interface UploadToken {
  id: number;
  label: string;
  createdBy: string;
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

export interface ProjectEvent {
  kind: 'project_created' | 'token_created' | 'token_revoked' | 'execution_received' | 'definition_workspace_set' | 'proposal_ignored' | 'proposal_restored';
  actor: string;
  subject: string;
  at: Date;
}

/** A token that may send runs now, with its project. */
export interface TokenGrant {
  tokenId: number;
  label: string;
  project: { id: number; organization: string; slug: string };
}

/**
 * Who may store a run in a project: an upload token, or a person signed in with `qa login` (an editor or admin of the
 * project's organization). The project's history names the token or the person.
 */
export type UploadGrant = { project: TokenGrant['project'] } & ({ tokenId: number; label: string } | { tokenId: null; person: string });

/** The project history's actor of a run sent with this grant. */
export const uploaderOf = (grant: UploadGrant): string => (grant.tokenId === null ? grant.person : `token ${grant.label}`);

/** A stored run: what the database keeps of it, and when it came. */
export interface Run extends ExecutionRecord {
  uploadedAt: Date;
}

export type RunFileName = 'results.json' | 'report.html' | 'junit.xml';

export class ConflictError extends Error {}

/** Some test cases, in one environment or in all. */
export interface TrustScope {
  environment?: string;
  testCases: string[];
}

/** A proposal of a redundant test that someone chose to ignore (DV8 decision 4); `subject` as proposalSubject() gives it. */
export interface TrustIgnore {
  kind: ProposalKind;
  subject: string;
  reason: string;
  ignoredBy: string;
  ignoredAt: Date;
}

/** An organization's DI Definition criteria token as stored: sealed (src/quality/sealed.ts), never the value. */
export interface StoredDefinitionToken {
  sealed: string;
  setBy: string;
  setAt: Date;
}

export interface QualityStore {
  projects(organization: string): Promise<Project[]>;
  project(organization: string, slug: string): Promise<Project | null>;
  /** Throws ConflictError when the organization already has the slug. */
  createProject(input: { organization: string; slug: string; name: string; createdBy: string }, now: Date): Promise<Project>;
  deleteProject(projectId: number): Promise<void>;
  tokens(projectId: number): Promise<UploadToken[]>;
  /** Throws ConflictError when the project already has MAX_ACTIVE_TOKENS working tokens. */
  createToken(projectId: number, input: { hash: string; label: string; createdBy: string; expiresAt: Date }, now: Date): Promise<UploadToken>;
  /** False when the project has no such token, or it is already revoked. */
  revokeToken(projectId: number, tokenId: number, by: string, now: Date): Promise<boolean>;
  /** The token's grant when it exists, is not revoked and has not expired. */
  tokenGrant(hash: string, now: Date): Promise<TokenGrant | null>;
  /** Stores a run with its test cases (replacing one with the same id); true when it is new. */
  saveExecution(
    grant: UploadGrant,
    record: ExecutionRecord,
    files: { name: string; bytes: Buffer }[],
    criteria: CriterionResult[],
    cases: CaseResult[],
    now: Date,
  ): Promise<boolean>;
  /**
   * The project's runs uploaded since `since` and their test cases, for the trust rules (src/quality/trust.ts); `only`
   * narrows both to one environment and the cases to some test cases (the answer to an upload).
   */
  trustData(projectId: number, since: Date, only?: TrustScope): Promise<{ runs: RunBrief[]; cases: CaseObservation[] }>;
  /** The proposals ignored in the project, the latest first. */
  ignores(projectId: number): Promise<TrustIgnore[]>;
  /** Ignores a proposal (again, with the new reason, when it already was) and notes it in the project's history. */
  ignoreProposal(projectId: number, ignore: Omit<TrustIgnore, 'ignoredAt'>, now: Date): Promise<void>;
  /** Lists an ignored proposal again and notes it; false when it was not ignored. */
  restoreProposal(projectId: number, kind: ProposalKind, subject: string, by: string, now: Date): Promise<boolean>;
  events(projectId: number, limit: number): Promise<ProjectEvent[]>;
  /** A project's runs, the newest finished first; `environment` narrows them. */
  runs(projectId: number, query: { environment?: string; offset: number; limit: number }): Promise<Run[]>;
  /** The environments the project's stored runs ran in, sorted. */
  environments(projectId: number): Promise<string[]>;
  run(projectId: number, id: string): Promise<Run | null>;
  runFile(projectId: number, id: string, name: RunFileName): Promise<Buffer | null>;
  runCriteria(projectId: number, id: string): Promise<CriterionResult[]>;
  /** Removes runs uploaded before `before`, except each project and environment's newest; gives how many went. */
  removeOldExecutions(before: Date): Promise<number>;
  /** Sets the DI Definition workspace of the project's stories and notes who did it. */
  setDefinitionWorkspace(projectId: number, workspace: string, by: string, now: Date): Promise<void>;
  /** The stories the project's runs name, the latest run first, at most `limit`. */
  stories(projectId: number, limit: number): Promise<StorySummary[]>;
  /** The newest runs (at most `limit`) that name a story. */
  storyRuns(projectId: number, key: string, limit: number): Promise<Run[]>;
  /** Per environment and criterion of a story, the newest run that names it (environment, then AC-n by number). */
  storyCoverage(projectId: number, key: string): Promise<CriterionCoverage[]>;
  /** The organization's sealed DI Definition criteria token, or null. */
  definitionToken(organization: string): Promise<StoredDefinitionToken | null>;
  /** Stores (or replaces) the organization's sealed token. */
  setDefinitionToken(organization: string, sealed: string, by: string, now: Date): Promise<void>;
  /** Removes it; false when there was none. */
  removeDefinitionToken(organization: string): Promise<boolean>;
  /**
   * Deletes an organization's projects (their upload tokens, runs with their files and results, history and ignored
   * proposals by cascade) and its DI Definition token; with `dryRun` only counts them. The suite operator's removal
   * of an organization (src/db/delete-organization-cli.ts).
   */
  deleteOrganization(organization: string, dryRun: boolean): Promise<RemovedOrganization>;
}

/** What deleteOrganization removed, or would remove. */
export interface RemovedOrganization {
  projects: number;
  tokens: number;
  executions: number;
  events: number;
  definitionTokens: number;
}

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const working = (t: { revokedAt: Date | null; expiresAt: Date }, now: Date) => !t.revokedAt && t.expiresAt > now;

interface MemoryExecution {
  projectId: number;
  record: ExecutionRecord;
  files: { name: string; bytes: Buffer }[];
  criteria: CriterionResult[];
  cases: CaseResult[];
  tokenId: number | null;
  uploadedAt: Date;
}

const asRun = (e: MemoryExecution): Run => ({ ...e.record, uploadedAt: e.uploadedAt });
/** The order of a project's runs: finished latest first (else uploaded), then by id. */
const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const newestFirst = (a: MemoryExecution, b: MemoryExecution) =>
  (b.record.finishedAt ?? b.uploadedAt).getTime() - (a.record.finishedAt ?? a.uploadedAt).getTime() || byCode(b.record.id, a.record.id);
const criterionNumber = (c: string) => Number(/(\d+)$/.exec(c)?.[1] ?? 0);
/** Story, then the criterion's number (AC-2 before AC-10), then test case; text compared by code point, as COLLATE "C". */
const byCriterion = (a: CriterionResult, b: CriterionResult) =>
  byCode(a.storyKey, b.storyKey) || criterionNumber(a.criterion) - criterionNumber(b.criterion) || byCode(a.testCase, b.testCase);

export function memoryQualityStore() {
  let seq = 0;
  const projects: Omit<Project, 'executions' | 'lastUploadAt'>[] = [];
  const at = (e: MemoryExecution) => e.record.finishedAt ?? e.uploadedAt;
  const tokens: (UploadToken & { projectId: number; hash: string })[] = [];
  const executions: MemoryExecution[] = [];
  const events: (ProjectEvent & { projectId: number })[] = [];
  const withCounts = (p: Omit<Project, 'executions' | 'lastUploadAt'>): Project => {
    const own = executions.filter((e) => e.projectId === p.id);
    const last = own.map((e) => e.uploadedAt.getTime()).sort((a, b) => b - a)[0];
    return { ...p, executions: own.length, lastUploadAt: last === undefined ? null : new Date(last) };
  };
  const definitionTokens = new Map<string, StoredDefinitionToken>();
  const ignored: (TrustIgnore & { projectId: number })[] = [];
  const strip = ({ projectId: _p, hash: _h, ...t }: (typeof tokens)[number]): UploadToken => t;
  const store: QualityStore & { executions: MemoryExecution[] } = {
    executions,
    async projects(organization) {
      return projects.filter((p) => p.organization === organization).sort((a, b) => a.name.localeCompare(b.name)).map(withCounts);
    },
    async project(organization, slug) {
      const p = projects.find((x) => x.organization === organization && x.slug === slug);
      return p ? withCounts(p) : null;
    },
    async createProject(input, now) {
      if (projects.some((p) => p.organization === input.organization && p.slug === input.slug)) throw new ConflictError('taken');
      const p = { id: ++seq, ...input, createdAt: now, definitionWorkspace: 'default' };
      projects.push(p);
      events.push({ projectId: p.id, kind: 'project_created', actor: input.createdBy, subject: input.name, at: now });
      return withCounts(p);
    },
    async deleteProject(projectId) {
      const gone = (x: { projectId: number }) => x.projectId === projectId;
      for (const list of [tokens, executions, events] as { projectId: number }[][]) {
        for (let i = list.length - 1; i >= 0; i--) if (gone(list[i]!)) list.splice(i, 1);
      }
      const i = projects.findIndex((p) => p.id === projectId);
      if (i >= 0) projects.splice(i, 1);
    },
    async tokens(projectId) {
      return tokens.filter((t) => t.projectId === projectId).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id).map(strip);
    },
    async createToken(projectId, input, now) {
      if (tokens.filter((t) => t.projectId === projectId && working(t, now)).length >= MAX_ACTIVE_TOKENS) throw new ConflictError('too many');
      const t = { id: ++seq, projectId, hash: input.hash, label: input.label, createdBy: input.createdBy, createdAt: now, expiresAt: input.expiresAt, lastUsedAt: null, revokedAt: null };
      tokens.push(t);
      events.push({ projectId, kind: 'token_created', actor: input.createdBy, subject: input.label, at: now });
      return strip(t);
    },
    async revokeToken(projectId, tokenId, by, now) {
      const t = tokens.find((x) => x.projectId === projectId && x.id === tokenId && !x.revokedAt);
      if (!t) return false;
      t.revokedAt = now;
      events.push({ projectId, kind: 'token_revoked', actor: by, subject: t.label, at: now });
      return true;
    },
    async tokenGrant(hash, now) {
      const t = tokens.find((x) => x.hash === hash && working(x, now));
      const p = t && projects.find((x) => x.id === t.projectId);
      return t && p ? { tokenId: t.id, label: t.label, project: { id: p.id, organization: p.organization, slug: p.slug } } : null;
    },
    async saveExecution(grant, record, files, criteria, cases, now) {
      const i = executions.findIndex((e) => e.projectId === grant.project.id && e.record.id === record.id);
      if (i >= 0) executions.splice(i, 1);
      executions.push({ projectId: grant.project.id, record, files, criteria, cases, tokenId: grant.tokenId, uploadedAt: now });
      const t = grant.tokenId === null ? undefined : tokens.find((x) => x.id === grant.tokenId);
      if (t) t.lastUsedAt = now;
      events.push({ projectId: grant.project.id, kind: 'execution_received', actor: uploaderOf(grant), subject: record.id, at: now });
      return i < 0;
    },
    async trustData(projectId, since, only) {
      const kept = executions.filter((e) => e.projectId === projectId && e.uploadedAt >= since && (!only?.environment || e.record.environment === only.environment));
      const named = only && new Set(only.testCases);
      return {
        runs: kept.map((e) => ({ id: e.record.id, environment: e.record.environment, status: e.record.status, uploadedAt: e.uploadedAt })),
        cases: kept.flatMap((e) =>
          e.cases
            .filter((c) => !named || named.has(c.testCase))
            .map((c) => ({ ...c, runId: e.record.id, uploadedAt: e.uploadedAt, environment: e.record.environment, commit: e.record.commit })),
        ),
      };
    },
    async events(projectId, limit) {
      return events.filter((e) => e.projectId === projectId).reverse().slice(0, limit).map(({ projectId: _p, ...e }) => e);
    },
    async runs(projectId, query) {
      return executions
        .filter((e) => e.projectId === projectId && (!query.environment || e.record.environment === query.environment))
        .sort(newestFirst)
        .slice(query.offset, query.offset + query.limit)
        .map(asRun);
    },
    async environments(projectId) {
      return [...new Set(executions.filter((e) => e.projectId === projectId).map((e) => e.record.environment))].sort();
    },
    async run(projectId, id) {
      const e = executions.find((x) => x.projectId === projectId && x.record.id === id);
      return e ? asRun(e) : null;
    },
    async runFile(projectId, id, name) {
      const e = executions.find((x) => x.projectId === projectId && x.record.id === id);
      return e?.files.find((f) => f.name === name)?.bytes ?? null;
    },
    async runCriteria(projectId, id) {
      const e = executions.find((x) => x.projectId === projectId && x.record.id === id);
      return e ? [...e.criteria].sort(byCriterion) : [];
    },
    async removeOldExecutions(before) {
      const newest = new Map<string, MemoryExecution>();
      for (const e of executions) {
        const key = `${e.projectId} ${e.record.environment}`;
        const n = newest.get(key);
        if (!n || e.uploadedAt > n.uploadedAt || (e.uploadedAt.getTime() === n.uploadedAt.getTime() && e.record.id > n.record.id)) newest.set(key, e);
      }
      const keep = new Set(newest.values());
      let removed = 0;
      for (let i = executions.length - 1; i >= 0; i--) {
        const e = executions[i]!;
        if (e.uploadedAt < before && !keep.has(e)) {
          executions.splice(i, 1);
          removed++;
        }
      }
      return removed;
    },
    async definitionToken(organization) {
      const t = definitionTokens.get(organization);
      return t ? { ...t } : null;
    },
    async setDefinitionToken(organization, sealed, by, now) {
      definitionTokens.set(organization, { sealed, setBy: by, setAt: now });
    },
    async removeDefinitionToken(organization) {
      return definitionTokens.delete(organization);
    },
    async deleteOrganization(organization, dryRun) {
      const ids = new Set(projects.filter((p) => p.organization === organization).map((p) => p.id));
      const mine = (x: { projectId: number }) => ids.has(x.projectId);
      const removed = {
        projects: ids.size,
        tokens: tokens.filter(mine).length,
        executions: executions.filter(mine).length,
        events: events.filter(mine).length,
        definitionTokens: definitionTokens.has(organization) ? 1 : 0,
      };
      if (dryRun) return removed;
      for (const id of ids) await store.deleteProject(id);
      for (let i = ignored.length - 1; i >= 0; i--) if (mine(ignored[i]!)) ignored.splice(i, 1);
      definitionTokens.delete(organization);
      return removed;
    },
    async ignores(projectId) {
      return ignored.filter((i) => i.projectId === projectId).sort((a, b) => b.ignoredAt.getTime() - a.ignoredAt.getTime()).map(({ projectId: _p, ...i }) => i);
    },
    async ignoreProposal(projectId, ignore, now) {
      if (!projects.some((p) => p.id === projectId)) return;
      const i = ignored.findIndex((x) => x.projectId === projectId && x.kind === ignore.kind && x.subject === ignore.subject);
      if (i >= 0) ignored.splice(i, 1);
      ignored.push({ projectId, ...ignore, ignoredAt: now });
      events.push({ projectId, kind: 'proposal_ignored', actor: ignore.ignoredBy, subject: ignore.subject, at: now });
    },
    async restoreProposal(projectId, kind, subject, by, now) {
      const i = ignored.findIndex((x) => x.projectId === projectId && x.kind === kind && x.subject === subject);
      if (i < 0) return false;
      ignored.splice(i, 1);
      events.push({ projectId, kind: 'proposal_restored', actor: by, subject, at: now });
      return true;
    },
    async setDefinitionWorkspace(projectId, workspace, by, now) {
      const p = projects.find((x) => x.id === projectId);
      if (!p) return;
      p.definitionWorkspace = workspace;
      events.push({ projectId, kind: 'definition_workspace_set', actor: by, subject: workspace, at: now });
    },
    async stories(projectId, limit) {
      const found = new Map<string, StorySummary>();
      for (const e of executions.filter((x) => x.projectId === projectId)) {
        for (const key of new Set(e.record.items)) {
          const s = found.get(key);
          if (!s) found.set(key, { key, runs: 1, lastRunAt: at(e) });
          else {
            s.runs++;
            if (at(e) > s.lastRunAt) s.lastRunAt = at(e);
          }
        }
      }
      return [...found.values()].sort((a, b) => b.lastRunAt.getTime() - a.lastRunAt.getTime() || byCode(a.key, b.key)).slice(0, limit);
    },
    async storyRuns(projectId, key, limit) {
      return executions.filter((e) => e.projectId === projectId && e.record.items.includes(key)).sort(newestFirst).slice(0, limit).map(asRun);
    },
    async storyCoverage(projectId, key) {
      const newest = new Map<string, { e: MemoryExecution; criterion: string }>();
      for (const e of executions.filter((x) => x.projectId === projectId).sort(newestFirst)) {
        for (const c of e.criteria.filter((x) => x.storyKey === key)) {
          const k = `${e.record.environment} ${c.criterion}`;
          if (!newest.has(k)) newest.set(k, { e, criterion: c.criterion });
        }
      }
      return [...newest.values()]
        .map(({ e, criterion }) => ({
          environment: e.record.environment, criterion, runId: e.record.id, runAt: at(e),
          cases: e.criteria.filter((c) => c.storyKey === key && c.criterion === criterion).sort(byCriterion).map((c) => ({ testCase: c.testCase, status: c.status })),
        }))
        .sort((a, b) => byCode(a.environment, b.environment) || criterionNumber(a.criterion) - criterionNumber(b.criterion) || byCode(a.criterion, b.criterion));
    },
  };
  return store;
}

interface ProjectRow {
  id: string;
  organization: string;
  slug: string;
  name: string;
  created_by: string;
  created_at: Date;
  executions: string;
  last_upload_at: Date | null;
  definition_workspace: string;
}

const project = (r: ProjectRow): Project => ({
  id: Number(r.id), organization: r.organization, slug: r.slug, name: r.name, createdBy: r.created_by, createdAt: r.created_at,
  executions: Number(r.executions), lastUploadAt: r.last_upload_at, definitionWorkspace: r.definition_workspace,
});

const PROJECT_SELECT = `SELECT p.id, p.organization, p.slug, p.name, p.created_by, p.created_at, p.definition_workspace,
  (SELECT count(*) FROM executions e WHERE e.project_id = p.id) AS executions,
  (SELECT max(e.uploaded_at) FROM executions e WHERE e.project_id = p.id) AS last_upload_at
  FROM projects p`;

interface TokenRow {
  id: string;
  label: string;
  created_by: string;
  created_at: Date;
  expires_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
}

interface RunRow {
  id: string;
  status: string;
  environment: string;
  scenario: string | null;
  started_at: Date | null;
  finished_at: Date | null;
  duration_ms: string | null;
  total: number;
  passed: number;
  failed: number;
  errored: number;
  skipped: number;
  fingerprint: string | null;
  repo: string | null;
  commit: string | null;
  change: string | null;
  items: string[];
  started_by: string | null;
  uploaded_at: Date;
  rerun_of: string | null;
}

const RUN_COLUMNS = `id, status, environment, scenario, started_at, finished_at, duration_ms, total, passed, failed, errored, skipped,
  fingerprint, repo, commit, change, items, started_by, uploaded_at, rerun_of`;

const run = (r: RunRow): Run => ({
  id: r.id, status: r.status, environment: r.environment, scenario: r.scenario, startedAt: r.started_at, finishedAt: r.finished_at,
  durationMs: r.duration_ms === null ? null : Number(r.duration_ms),
  counts: { total: r.total, passed: r.passed, failed: r.failed, errored: r.errored, skipped: r.skipped },
  fingerprint: r.fingerprint, repo: r.repo, commit: r.commit, change: r.change, items: r.items, startedBy: r.started_by, rerunOf: r.rerun_of,
  uploadedAt: r.uploaded_at,
});

const token = (r: TokenRow): UploadToken => ({
  id: Number(r.id), label: r.label, createdBy: r.created_by, createdAt: r.created_at, expiresAt: r.expires_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at,
});

async function inTransaction<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export function postgresQualityStore(pool: pg.Pool): QualityStore {
  return {
    async projects(organization) {
      const { rows } = await pool.query<ProjectRow>(`${PROJECT_SELECT} WHERE p.organization = $1 ORDER BY lower(p.name), p.slug`, [organization]);
      return rows.map(project);
    },
    async project(organization, slug) {
      const { rows } = await pool.query<ProjectRow>(`${PROJECT_SELECT} WHERE p.organization = $1 AND p.slug = $2`, [organization, slug]);
      return rows[0] ? project(rows[0]) : null;
    },
    async createProject(input, now) {
      return inTransaction(pool, async (c) => {
        const { rows } = await c.query<{ id: string }>(
          'INSERT INTO projects (organization, slug, name, created_by, created_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (organization, slug) DO NOTHING RETURNING id',
          [input.organization, input.slug, input.name, input.createdBy, now],
        );
        if (!rows[0]) throw new ConflictError('taken');
        await c.query("INSERT INTO project_events (project_id, kind, actor, subject, at) VALUES ($1, 'project_created', $2, $3, $4)", [rows[0].id, input.createdBy, input.name, now]);
        return { id: Number(rows[0].id), ...input, createdAt: now, executions: 0, lastUploadAt: null, definitionWorkspace: 'default' };
      });
    },
    async deleteProject(projectId) {
      await pool.query('DELETE FROM projects WHERE id = $1', [projectId]);
    },
    async tokens(projectId) {
      const { rows } = await pool.query<TokenRow>(
        'SELECT id, label, created_by, created_at, expires_at, last_used_at, revoked_at FROM upload_tokens WHERE project_id = $1 ORDER BY created_at DESC, id DESC',
        [projectId],
      );
      return rows.map(token);
    },
    async createToken(projectId, input, now) {
      return inTransaction(pool, async (c) => {
        // The project's row lock makes the count and the insert one step for two editors at once.
        await c.query('SELECT 1 FROM projects WHERE id = $1 FOR UPDATE', [projectId]);
        const { rows: active } = await c.query<{ n: string }>(
          'SELECT count(*) AS n FROM upload_tokens WHERE project_id = $1 AND revoked_at IS NULL AND expires_at > $2',
          [projectId, now],
        );
        if (Number(active[0]!.n) >= MAX_ACTIVE_TOKENS) throw new ConflictError('too many');
        const { rows } = await c.query<TokenRow>(
          `INSERT INTO upload_tokens (project_id, hash, label, created_by, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, label, created_by, created_at, expires_at, last_used_at, revoked_at`,
          [projectId, input.hash, input.label, input.createdBy, now, input.expiresAt],
        );
        await c.query("INSERT INTO project_events (project_id, kind, actor, subject, at) VALUES ($1, 'token_created', $2, $3, $4)", [projectId, input.createdBy, input.label, now]);
        return token(rows[0]!);
      });
    },
    async revokeToken(projectId, tokenId, by, now) {
      return inTransaction(pool, async (c) => {
        const { rows } = await c.query<{ label: string }>(
          'UPDATE upload_tokens SET revoked_at = $3, revoked_by = $4 WHERE project_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING label',
          [projectId, tokenId, now, by],
        );
        if (!rows[0]) return false;
        await c.query("INSERT INTO project_events (project_id, kind, actor, subject, at) VALUES ($1, 'token_revoked', $2, $3, $4)", [projectId, by, rows[0].label, now]);
        return true;
      });
    },
    async tokenGrant(hash, now) {
      const { rows } = await pool.query<{ token_id: string; label: string; project_id: string; organization: string; slug: string }>(
        `SELECT t.id AS token_id, t.label, p.id AS project_id, p.organization, p.slug FROM upload_tokens t JOIN projects p ON p.id = t.project_id
         WHERE t.hash = $1 AND t.revoked_at IS NULL AND t.expires_at > $2`,
        [hash, now],
      );
      const r = rows[0];
      return r ? { tokenId: Number(r.token_id), label: r.label, project: { id: Number(r.project_id), organization: r.organization, slug: r.slug } } : null;
    },
    async saveExecution(grant, record, files, criteria, cases, now) {
      return inTransaction(pool, async (c) => {
        const projectId = grant.project.id;
        const { rows: gone } = await c.query('DELETE FROM executions WHERE project_id = $1 AND id = $2 RETURNING id', [projectId, record.id]);
        await c.query(
          `INSERT INTO executions (project_id, id, status, environment, scenario, started_at, finished_at, duration_ms, total, passed, failed, errored,
             skipped, fingerprint, repo, commit, change, items, started_by, token_id, uploaded_at, rerun_of)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)`,
          [
            projectId, record.id, record.status, record.environment, record.scenario, record.startedAt, record.finishedAt, record.durationMs,
            record.counts.total, record.counts.passed, record.counts.failed, record.counts.errored, record.counts.skipped, record.fingerprint,
            record.repo, record.commit, record.change, record.items, record.startedBy, grant.tokenId, now, record.rerunOf,
          ],
        );
        for (const f of files) {
          await c.query('INSERT INTO execution_files (project_id, execution_id, name, bytes, sha256, size) VALUES ($1, $2, $3, $4, $5, $6)', [
            projectId, record.id, f.name, f.bytes, sha256(f.bytes), f.bytes.length,
          ]);
        }
        if (criteria.length) {
          await c.query(
            `INSERT INTO criterion_results (project_id, execution_id, story_key, criterion, test_case, status)
             SELECT $1, $2, * FROM unnest($3::text[], $4::text[], $5::text[], $6::text[])`,
            [projectId, record.id, criteria.map((x) => x.storyKey), criteria.map((x) => x.criterion), criteria.map((x) => x.testCase), criteria.map((x) => x.status)],
          );
        }
        if (cases.length) {
          await c.query(
            `INSERT INTO test_results (project_id, execution_id, test_case, status, classification, duration_ms, steps_hash)
             SELECT $1, $2, * FROM unnest($3::text[], $4::text[], $5::text[], $6::bigint[], $7::text[])`,
            [
              projectId, record.id, cases.map((x) => x.testCase), cases.map((x) => x.status), cases.map((x) => x.classification),
              cases.map((x) => x.durationMs), cases.map((x) => x.stepsHash),
            ],
          );
        }
        if (grant.tokenId !== null) await c.query('UPDATE upload_tokens SET last_used_at = $2 WHERE id = $1', [grant.tokenId, now]);
        await c.query("INSERT INTO project_events (project_id, kind, actor, subject, at) VALUES ($1, 'execution_received', $2, $3, $4)", [
          projectId, uploaderOf(grant), record.id, now,
        ]);
        return gone.length === 0;
      });
    },
    async trustData(projectId, since, only) {
      const environment = only?.environment ?? null;
      const testCases = only ? only.testCases : null;
      const { rows: runs } = await pool.query<{ id: string; environment: string; status: string; uploaded_at: Date }>(
        'SELECT id, environment, status, uploaded_at FROM executions WHERE project_id = $1 AND uploaded_at >= $2 AND ($3::text IS NULL OR environment = $3)',
        [projectId, since, environment],
      );
      const { rows: cases } = await pool.query<{
        execution_id: string; uploaded_at: Date; environment: string; commit: string | null; test_case: string; steps_hash: string | null;
        status: string; classification: string | null; duration_ms: string | null;
      }>(
        `SELECT t.execution_id, e.uploaded_at, e.environment, e.commit, t.test_case, t.steps_hash, t.status, t.classification, t.duration_ms
         FROM test_results t JOIN executions e ON e.project_id = t.project_id AND e.id = t.execution_id
         WHERE t.project_id = $1 AND e.uploaded_at >= $2 AND ($3::text IS NULL OR e.environment = $3)
           AND ($4::text[] IS NULL OR t.test_case = ANY($4::text[]))`,
        [projectId, since, environment, testCases],
      );
      return {
        runs: runs.map((r) => ({ id: r.id, environment: r.environment, status: r.status, uploadedAt: r.uploaded_at })),
        cases: cases.map((r) => ({
          runId: r.execution_id, uploadedAt: r.uploaded_at, environment: r.environment, commit: r.commit, testCase: r.test_case, stepsHash: r.steps_hash,
          status: r.status, classification: r.classification, durationMs: r.duration_ms === null ? null : Number(r.duration_ms),
        })),
      };
    },
    async events(projectId, limit) {
      const { rows } = await pool.query<{ kind: ProjectEvent['kind']; actor: string; subject: string; at: Date }>(
        'SELECT kind, actor, subject, at FROM project_events WHERE project_id = $1 ORDER BY at DESC, id DESC LIMIT $2',
        [projectId, limit],
      );
      return rows;
    },
    async runs(projectId, query) {
      const { rows } = await pool.query<RunRow>(
        `SELECT ${RUN_COLUMNS} FROM executions WHERE project_id = $1 AND ($2::text IS NULL OR environment = $2)
         ORDER BY coalesce(finished_at, uploaded_at) DESC, id COLLATE "C" DESC OFFSET $3 LIMIT $4`,
        [projectId, query.environment ?? null, query.offset, query.limit],
      );
      return rows.map(run);
    },
    async environments(projectId) {
      const { rows } = await pool.query<{ environment: string }>('SELECT environment FROM executions WHERE project_id = $1 GROUP BY environment ORDER BY environment COLLATE "C"', [projectId]);
      return rows.map((r) => r.environment);
    },
    async run(projectId, id) {
      const { rows } = await pool.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM executions WHERE project_id = $1 AND id = $2`, [projectId, id]);
      return rows[0] ? run(rows[0]) : null;
    },
    async runFile(projectId, id, name) {
      const { rows } = await pool.query<{ bytes: Buffer }>('SELECT bytes FROM execution_files WHERE project_id = $1 AND execution_id = $2 AND name = $3', [projectId, id, name]);
      return rows[0]?.bytes ?? null;
    },
    async runCriteria(projectId, id) {
      const { rows } = await pool.query<{ story_key: string; criterion: string; test_case: string; status: string }>(
        `SELECT story_key, criterion, test_case, status FROM criterion_results WHERE project_id = $1 AND execution_id = $2
         ORDER BY story_key COLLATE "C", coalesce((substring(criterion from '[0-9]+$'))::int, 0), test_case COLLATE "C"`,
        [projectId, id],
      );
      return rows.map((r) => ({ storyKey: r.story_key, criterion: r.criterion, testCase: r.test_case, status: r.status }));
    },
    async removeOldExecutions(before) {
      return inTransaction(pool, async (c) => {
        const { rowCount } = await c.query(
          `DELETE FROM executions e USING (
             SELECT project_id, id, row_number() OVER (PARTITION BY project_id, environment ORDER BY uploaded_at DESC, id DESC) AS n FROM executions
           ) ranked
           WHERE e.project_id = ranked.project_id AND e.id = ranked.id AND ranked.n > 1 AND e.uploaded_at < $1`,
          [before],
        );
        // Notes of runs received go after the same time as the runs; the rest of the project's log stays.
        await c.query("DELETE FROM project_events WHERE at < $1 AND kind = 'execution_received'", [before]);
        return rowCount ?? 0;
      });
    },
    async definitionToken(organization) {
      const { rows } = await pool.query<{ sealed: string; set_by: string; set_at: Date }>('SELECT sealed, set_by, set_at FROM definition_tokens WHERE organization = $1', [organization]);
      return rows[0] ? { sealed: rows[0].sealed, setBy: rows[0].set_by, setAt: rows[0].set_at } : null;
    },
    async setDefinitionToken(organization, sealed, by, now) {
      await pool.query(
        'INSERT INTO definition_tokens (organization, sealed, set_by, set_at) VALUES ($1, $2, $3, $4) ON CONFLICT (organization) DO UPDATE SET sealed = $2, set_by = $3, set_at = $4',
        [organization, sealed, by, now],
      );
    },
    async removeDefinitionToken(organization) {
      const { rowCount } = await pool.query('DELETE FROM definition_tokens WHERE organization = $1', [organization]);
      return (rowCount ?? 0) > 0;
    },
    async deleteOrganization(organization, dryRun) {
      return inTransaction(pool, async (c) => {
        const { rows } = await c.query<Record<keyof RemovedOrganization, string>>(
          `SELECT (SELECT count(*) FROM projects WHERE organization = $1) AS projects,
                  (SELECT count(*) FROM upload_tokens t JOIN projects p ON p.id = t.project_id WHERE p.organization = $1) AS tokens,
                  (SELECT count(*) FROM executions e JOIN projects p ON p.id = e.project_id WHERE p.organization = $1) AS executions,
                  (SELECT count(*) FROM project_events v JOIN projects p ON p.id = v.project_id WHERE p.organization = $1) AS events,
                  (SELECT count(*) FROM definition_tokens WHERE organization = $1) AS "definitionTokens"`,
          [organization],
        );
        const r = rows[0]!;
        const removed = { projects: Number(r.projects), tokens: Number(r.tokens), executions: Number(r.executions), events: Number(r.events), definitionTokens: Number(r.definitionTokens) };
        if (dryRun) return removed;
        await c.query('DELETE FROM projects WHERE organization = $1', [organization]);
        await c.query('DELETE FROM definition_tokens WHERE organization = $1', [organization]);
        return removed;
      });
    },
    async ignores(projectId) {
      const { rows } = await pool.query<{ kind: ProposalKind; subject: string; reason: string; ignored_by: string; ignored_at: Date }>(
        'SELECT kind, subject, reason, ignored_by, ignored_at FROM trust_ignores WHERE project_id = $1 ORDER BY ignored_at DESC, kind, subject COLLATE "C"',
        [projectId],
      );
      return rows.map((r) => ({ kind: r.kind, subject: r.subject, reason: r.reason, ignoredBy: r.ignored_by, ignoredAt: r.ignored_at }));
    },
    async ignoreProposal(projectId, ignore, now) {
      await inTransaction(pool, async (c) => {
        const { rowCount } = await c.query(
          `INSERT INTO trust_ignores (project_id, kind, subject, reason, ignored_by, ignored_at) SELECT id, $2, $3, $4, $5, $6 FROM projects WHERE id = $1
           ON CONFLICT (project_id, kind, subject) DO UPDATE SET reason = $4, ignored_by = $5, ignored_at = $6`,
          [projectId, ignore.kind, ignore.subject, ignore.reason, ignore.ignoredBy, now],
        );
        if (!rowCount) return;
        await c.query("INSERT INTO project_events (project_id, kind, actor, subject, at) VALUES ($1, 'proposal_ignored', $2, $3, $4)", [projectId, ignore.ignoredBy, ignore.subject, now]);
      });
    },
    async restoreProposal(projectId, kind, subject, by, now) {
      return inTransaction(pool, async (c) => {
        const { rowCount } = await c.query('DELETE FROM trust_ignores WHERE project_id = $1 AND kind = $2 AND subject = $3', [projectId, kind, subject]);
        if (!rowCount) return false;
        await c.query("INSERT INTO project_events (project_id, kind, actor, subject, at) VALUES ($1, 'proposal_restored', $2, $3, $4)", [projectId, by, subject, now]);
        return true;
      });
    },
    async setDefinitionWorkspace(projectId, workspace, by, now) {
      await inTransaction(pool, async (c) => {
        const { rowCount } = await c.query('UPDATE projects SET definition_workspace = $2 WHERE id = $1', [projectId, workspace]);
        if (!rowCount) return;
        await c.query("INSERT INTO project_events (project_id, kind, actor, subject, at) VALUES ($1, 'definition_workspace_set', $2, $3, $4)", [projectId, by, workspace, now]);
      });
    },
    async stories(projectId, limit) {
      const { rows } = await pool.query<{ key: string; runs: string; last_run_at: Date }>(
        `SELECT k.key, count(*) AS runs, max(coalesce(e.finished_at, e.uploaded_at)) AS last_run_at
         FROM executions e CROSS JOIN LATERAL (SELECT DISTINCT unnest(e.items) AS key) k
         WHERE e.project_id = $1 GROUP BY k.key ORDER BY last_run_at DESC, k.key COLLATE "C" LIMIT $2`,
        [projectId, limit],
      );
      return rows.map((r) => ({ key: r.key, runs: Number(r.runs), lastRunAt: r.last_run_at }));
    },
    async storyRuns(projectId, key, limit) {
      const { rows } = await pool.query<RunRow>(
        `SELECT ${RUN_COLUMNS} FROM executions WHERE project_id = $1 AND items @> ARRAY[$2::text]
         ORDER BY coalesce(finished_at, uploaded_at) DESC, id COLLATE "C" DESC LIMIT $3`,
        [projectId, key, limit],
      );
      return rows.map(run);
    },
    async storyCoverage(projectId, key) {
      const { rows } = await pool.query<{ environment: string; criterion: string; run_id: string; run_at: Date; test_case: string; status: string }>(
        `WITH newest AS (
           SELECT DISTINCT ON (e.environment, c.criterion) e.environment, c.criterion, e.id AS run_id, coalesce(e.finished_at, e.uploaded_at) AS run_at
           FROM criterion_results c JOIN executions e ON e.project_id = c.project_id AND e.id = c.execution_id
           WHERE c.project_id = $1 AND c.story_key = $2
           ORDER BY e.environment, c.criterion, coalesce(e.finished_at, e.uploaded_at) DESC, e.id COLLATE "C" DESC
         )
         SELECT n.environment, n.criterion, n.run_id, n.run_at, c.test_case, c.status FROM newest n
         JOIN criterion_results c ON c.project_id = $1 AND c.execution_id = n.run_id AND c.story_key = $2 AND c.criterion = n.criterion
         ORDER BY n.environment COLLATE "C", coalesce((substring(n.criterion from '[0-9]+$'))::int, 0), n.criterion COLLATE "C", c.test_case COLLATE "C"`,
        [projectId, key],
      );
      const out: CriterionCoverage[] = [];
      for (const r of rows) {
        const last = out.at(-1);
        if (last && last.environment === r.environment && last.criterion === r.criterion) last.cases.push({ testCase: r.test_case, status: r.status });
        else out.push({ environment: r.environment, criterion: r.criterion, runId: r.run_id, runAt: r.run_at, cases: [{ testCase: r.test_case, status: r.status }] });
      }
      return out;
    },
  };
}
