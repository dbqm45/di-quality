import { createHash, randomBytes } from 'node:crypto';

/**
 * DI Quality's own rules, without I/O (step Q2 of docs/plan-quality-service.pl.md in dbqm45/qa-platform): the names a
 * project may take, the upload tokens, and the check of a run `qa` sends before anything of it is stored. The patterns
 * are qa's own (packages/qa_schemas/base.py and qa_reporting/pdi_event.py), so what `qa` writes passes and nothing else
 * does.
 */

/** `project.id` of qa.yaml (qa's IDENTIFIER_PATTERN); also the environment of a run. */
export const IDENTIFIER = /^[a-z][a-z0-9_-]{0,63}$/;
/** Ids of runs and test cases (qa's STABLE_ID_PATTERN). */
export const STABLE_ID = /^[a-z0-9][a-z0-9_.:-]{0,199}$/;
/** A scenario's tag without `@` (qa's TAG_PATTERN). */
export const TAG = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;
/** A work item key, e.g. PAY-124 or CHG-12. */
export const KEY = /^[A-Z][A-Z0-9]+-[0-9]+$/;
/** `PAY-124:AC-2`: the story and the acceptance criterion a scenario covers. */
const CRITERION_TAG = /^([A-Z][A-Z0-9]+-[0-9]+):(AC-[0-9]+)$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const COMMIT = /^[0-9a-f]{7,40}$/;

/** The one version of results.json this service reads (qa's RESULTS_SCHEMA_VERSION). */
export const RESULTS_SCHEMA_VERSION = 1;
/** The whole request of one run, in bytes (decision Q-3). */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_TEST_CASES = 5000;
export const MAX_TAGS = 200;
export const MAX_ITEMS = 100;
export const MAX_PROJECT_NAME = 100;
export const MAX_TOKEN_LABEL = 60;
/** Upload tokens a project may have that still work (neither revoked nor expired). */
export const MAX_ACTIVE_TOKENS = 10;
/** The lifetimes an upload token may have, in days; 365 by default (decision Q2-1, no token without an end). */
export const TOKEN_DAYS = [30, 90, 365] as const;
export const DEFAULT_TOKEN_DAYS = 365;
export const TOKEN_PREFIX = 'dqu_';

const FINISHED = new Set(['passed', 'failed', 'error', 'cancelled']);
/** qa's failure classification: a short snake_case word (application_bug, environment_error, …). */
const CLASSIFICATION = /^[a-z][a-z0-9_]{0,49}$/;
const MAX_STEPS_HASH = 200;

/** A new upload token: the value shown once and the SHA-256 that is kept. */
export function newUploadToken(): { value: string; hash: string } {
  const value = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  return { value, hash: hashToken(value) };
}

export const hashToken = (value: string): string => createHash('sha256').update(value).digest('hex');

/** Whether a header value looks like an upload token at all (a cheap refusal before any lookup). */
export const isUploadToken = (value: string): boolean => /^dqu_[A-Za-z0-9_-]{43}$/.test(value);

/** The problem with a project's name and slug, or null. */
export function projectProblem(input: { slug: string; name: string }): string | null {
  if (!IDENTIFIER.test(input.slug)) {
    return "The project id must start with a lowercase letter and hold only lowercase letters, digits, '-' or '_' (at most 64), like project.id in qa.yaml.";
  }
  const name = input.name.trim();
  if (!name || name.length > MAX_PROJECT_NAME) return `The name must be 1–${MAX_PROJECT_NAME} characters.`;
  return null;
}

export interface CriterionResult {
  storyKey: string;
  criterion: string;
  testCase: string;
  status: string;
}

/**
 * One test case of a run as DV8 keeps it (migration 006): its result, why it failed, how long it took and the hash of
 * its steps and parameters (`fingerprint.test_cases` of results.json), so two runs of the same test with the same steps
 * can be compared. Classification, duration and hash are read defensively: a field of another shape is null.
 */
export interface CaseResult {
  testCase: string;
  status: string;
  classification: string | null;
  durationMs: number | null;
  stepsHash: string | null;
}

/** What is kept of a run besides its files. */
export interface ExecutionRecord {
  id: string;
  status: string;
  environment: string;
  scenario: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  durationMs: number | null;
  counts: { total: number; passed: number; failed: number; errored: number; skipped: number };
  fingerprint: string | null;
  repo: string | null;
  commit: string | null;
  change: string | null;
  items: string[];
  startedBy: string | null;
  /** The run this one repeated (`qa rerun`), when results.json says so. */
  rerunOf: string | null;
}

export interface Upload {
  /** The run's project as qa.yaml names it; must be the token's project. */
  projectId: string;
  record: ExecutionRecord;
  files: { name: 'results.json' | 'report.html' | 'junit.xml'; bytes: Buffer }[];
  criteria: CriterionResult[];
  cases: CaseResult[];
}

export class UploadError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (message: string) => new UploadError(400, message);

function text(v: unknown, field: string, pattern?: RegExp, max = 200): string {
  if (typeof v !== 'string' || !v || v.length > max || (pattern && !pattern.test(v))) throw bad(`${field} is missing or not valid`);
  return v;
}

function optionalText(v: unknown, field: string, pattern?: RegExp, max = 200): string | null {
  return v === undefined || v === null ? null : text(v, field, pattern, max);
}

function time(v: unknown, field: string): Date | null {
  if (v === undefined || v === null) return null;
  // qa writes timezone-aware ISO 8601 times (pydantic AwareDatetime).
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(v)) throw bad(`${field} is not a time with a zone`);
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw bad(`${field} is not a time with a zone`);
  return d;
}

/**
 * Checks the body of POST /api/v1/executions — `{ results, report_html, junit_xml?, context? }` — field by field,
 * before anything is stored, and gives what is kept. `results` is qa's results.json (ExecutionReport); only the fields
 * read here are checked, the file is kept as it came. `context` is what results.json does not know (the repository
 * and commit tested, the change and items, who started the run), as `qa` sends it to DI Decision. An unknown
 * `schema_version` is 422 and names it; anything else wrong is 400.
 */
export function parseUpload(body: unknown): Upload {
  if (!isObject(body)) throw bad('the body must be a JSON object with results and report_html');
  const known = new Set(['results', 'report_html', 'junit_xml', 'context']);
  const unknown = Object.keys(body).filter((k) => !known.has(k));
  if (unknown.length) throw bad(`unknown fields: ${unknown.slice(0, 5).join(', ')}`);
  const results = body.results;
  if (!isObject(results)) throw bad('results must be the results.json object of a run');
  const version = results.schema_version ?? RESULTS_SCHEMA_VERSION;
  if (version !== RESULTS_SCHEMA_VERSION) {
    throw new UploadError(422, `results.json schema_version ${JSON.stringify(version).slice(0, 20)} is not supported; this service reads ${RESULTS_SCHEMA_VERSION}`);
  }
  if (typeof body.report_html !== 'string' || !body.report_html) throw bad('report_html must be the report.html of the run');
  if (body.junit_xml !== undefined && (typeof body.junit_xml !== 'string' || !body.junit_xml)) throw bad('junit_xml must be the JUnit XML of the run, or left out');

  const execution = results.execution;
  if (!isObject(execution)) throw bad('results.execution is missing');
  const id = text(execution.id, 'results.execution.id', STABLE_ID);
  const projectId = text(execution.project_id, 'results.execution.project_id', IDENTIFIER, 64);
  const environment = text(execution.environment, 'results.execution.environment', IDENTIFIER, 64);
  const status = text(execution.status, 'results.execution.status', undefined, 20);
  if (!FINISHED.has(status)) throw new UploadError(422, `the run has not finished (its status is ${status}); send it once it has`);
  const createdAt = time(execution.created_at, 'results.execution.created_at');
  const startedAt = time(execution.started_at, 'results.execution.started_at') ?? createdAt;
  const finishedAt = time(execution.finished_at, 'results.execution.finished_at');

  const source = results.source;
  const scenario = isObject(source) ? optionalText(source.scenario, 'results.source.scenario', undefined, 200) : null;
  const fingerprint = isObject(results.fingerprint) ? optionalText(results.fingerprint.value, 'results.fingerprint.value', /^sha256:[0-9a-f]{64}$/, 71) : null;

  const tags = results.tags ?? [];
  if (!Array.isArray(tags) || tags.length > MAX_TAGS) throw bad(`results.tags must be a list of at most ${MAX_TAGS} tags`);
  for (const t of tags) text(t, 'a tag in results.tags', TAG, 100);

  const cases = results.results ?? [];
  if (!Array.isArray(cases) || cases.length > MAX_TEST_CASES) throw bad(`results.results must be a list of at most ${MAX_TEST_CASES} test results`);
  const counts = { total: cases.length, passed: 0, failed: 0, errored: 0, skipped: 0 };
  const outcomes: { testCase: string; status: string }[] = [];
  const stepHashes = isObject(results.fingerprint) && isObject(results.fingerprint.test_cases) ? results.fingerprint.test_cases : {};
  const caseResults = new Map<string, CaseResult>();
  for (const c of cases) {
    if (!isObject(c)) throw bad('a test result in results.results is not an object');
    const testCase = text(c.test_case_id, 'results.results[].test_case_id', STABLE_ID);
    const s = text(c.status, 'results.results[].status', undefined, 20);
    if (!FINISHED.has(s)) throw bad(`results.results[].status ${s} is not a final status`);
    if (s === 'passed') counts.passed++;
    else if (s === 'failed') counts.failed++;
    else if (s === 'error') counts.errored++;
    else counts.skipped++;
    outcomes.push({ testCase, status: s });
    if (!caseResults.has(testCase)) {
      const failure = isObject(c.failure) ? c.failure : null;
      const hash = Object.hasOwn(stepHashes, testCase) ? stepHashes[testCase] : null;
      caseResults.set(testCase, {
        testCase,
        status: s,
        classification: failure && typeof failure.classification === 'string' && CLASSIFICATION.test(failure.classification) ? failure.classification : null,
        durationMs: typeof c.duration_ms === 'number' && Number.isFinite(c.duration_ms) && c.duration_ms >= 0 ? Math.round(c.duration_ms) : null,
        stepsHash: typeof hash === 'string' && hash.length > 0 && hash.length <= MAX_STEPS_HASH ? hash : null,
      });
    }
  }

  const context = body.context ?? {};
  if (!isObject(context)) throw bad('context must be an object');
  const contextKnown = new Set(['repo', 'commit', 'change', 'items', 'started_by']);
  const contextUnknown = Object.keys(context).filter((k) => !contextKnown.has(k));
  if (contextUnknown.length) throw bad(`unknown fields in context: ${contextUnknown.slice(0, 5).join(', ')}`);
  const repo = optionalText(context.repo, 'context.repo', REPO, 200);
  const commit = optionalText(context.commit, 'context.commit', COMMIT, 40);
  const change = optionalText(context.change, 'context.change', KEY, 50);
  const items = context.items ?? [];
  if (!Array.isArray(items) || items.length > MAX_ITEMS) throw bad(`context.items must be a list of at most ${MAX_ITEMS} keys`);
  for (const item of items) text(item, 'a key in context.items', KEY, 50);
  let startedBy: string | null = null;
  if (context.started_by !== undefined && context.started_by !== null) {
    if (!isObject(context.started_by)) throw bad('context.started_by must be an object with a name');
    startedBy = text(context.started_by.name, 'context.started_by.name', undefined, 200);
  }

  // A tag like PAY-124:AC-2 names the criterion every test case of the scenario covers; PAY-124 alone an item.
  const criteria: CriterionResult[] = [];
  const tagItems: string[] = [];
  for (const t of tags as string[]) {
    const m = CRITERION_TAG.exec(t);
    if (m) {
      tagItems.push(m[1]!);
      for (const o of outcomes) criteria.push({ storyKey: m[1]!, criterion: m[2]!, testCase: o.testCase, status: o.status });
    } else if (KEY.test(t)) tagItems.push(t);
  }
  const unique = new Map(criteria.map((c) => [`${c.storyKey} ${c.criterion} ${c.testCase}`, c]));

  return {
    projectId,
    record: {
      id, status, environment, scenario, startedAt, finishedAt,
      durationMs: startedAt && finishedAt ? Math.max(0, finishedAt.getTime() - startedAt.getTime()) : null,
      counts, fingerprint, repo, commit, change,
      items: [...new Set([...(items as string[]), ...tagItems])].slice(0, MAX_ITEMS),
      startedBy,
      rerunOf: typeof execution.rerun_of === 'string' && STABLE_ID.test(execution.rerun_of) ? execution.rerun_of : null,
    },
    files: [
      { name: 'results.json', bytes: Buffer.from(JSON.stringify(results)) },
      { name: 'report.html', bytes: Buffer.from(body.report_html) },
      ...(typeof body.junit_xml === 'string' ? [{ name: 'junit.xml' as const, bytes: Buffer.from(body.junit_xml) }] : []),
    ],
    criteria: [...unique.values()],
    cases: [...caseResults.values()],
  };
}

/** One test case of a run as its page shows it; read from the stored results.json. */
export interface CaseRow {
  id: string;
  name: string;
  status: string;
  durationMs: number | null;
  failure: { classification: string; message: string } | null;
}

export interface RunDetails {
  cases: CaseRow[];
  /** The run's own failure (setup, environment), when it has one. */
  failure: { classification: string; message: string } | null;
  tags: string[];
  mocked: string[];
}

const MAX_SHOWN_MESSAGE = 2000;
const shortText = (v: unknown, max: number): string | null => (typeof v === 'string' && v ? (v.length > max ? `${v.slice(0, max)}…` : v) : null);
const failureOf = (v: unknown) => {
  if (!isObject(v)) return null;
  const message = shortText(v.message, MAX_SHOWN_MESSAGE);
  return message ? { classification: shortText(v.classification, 40) ?? 'unknown', message } : null;
};

/**
 * What a run's page shows of its results.json. The file was checked when it came (parseUpload) for the fields kept in
 * the database; the rest is read here defensively: a field of another shape is left out, never trusted.
 */
export function runDetails(resultsJson: Buffer | null): RunDetails {
  let results: unknown = null;
  try {
    results = resultsJson ? JSON.parse(resultsJson.toString('utf8')) : null;
  } catch {
    results = null;
  }
  if (!isObject(results)) return { cases: [], failure: null, tags: [], mocked: [] };
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length <= 100) : []);
  const cases = (Array.isArray(results.results) ? results.results : []).filter(isObject).map((c): CaseRow => ({
    id: shortText(c.test_case_id, 200) ?? '—',
    name: shortText(c.name, 300) ?? shortText(c.test_case_id, 200) ?? '—',
    status: shortText(c.status, 20) ?? 'unknown',
    durationMs: typeof c.duration_ms === 'number' && Number.isFinite(c.duration_ms) && c.duration_ms >= 0 ? c.duration_ms : null,
    failure: failureOf(c.failure),
  }));
  return { cases, failure: failureOf(results.failure), tags: strings(results.tags), mocked: strings(results.mocked) };
}
