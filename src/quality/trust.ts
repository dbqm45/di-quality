/**
 * Test trust (DV8, dbqm45/pdi docs/plan-dv8-zaufanie-do-testow.md, decisions 2–4 and 8): pure rules over the test
 * cases of a project's runs. No statistics and no model: every mark has its evidence in two runs, and nothing here
 * changes, hides or removes a test. Measured per test, project and environment, never per person.
 */

/** How far back the rules look (decision 8): shorter than the 90 days a run is kept. */
export const TRUST_WINDOW_DAYS = 30;
/** Runs a test case must be in, all of them cancelled, before it is proposed as never reaching a result. */
export const MIN_RUNS_ALWAYS_CANCELLED = 5;
/** Slowest test cases that never failed, shown as cost (never labelled redundant). */
export const SLOWEST_SHOWN = 5;
/** Failure classes that say the environment failed, not the test (qa's FailureClassification). */
export const ENVIRONMENT_NOISE = new Set(['environment_error', 'dependency_error']);

/** One test case in one run, with what the rules need of the run. */
export interface CaseObservation {
  runId: string;
  uploadedAt: Date;
  environment: string;
  commit: string | null;
  testCase: string;
  stepsHash: string | null;
  status: string;
  classification: string | null;
  durationMs: number | null;
}

/** A run as the trust figures count it. */
export interface RunBrief {
  id: string;
  environment: string;
  status: string;
  uploadedAt: Date;
}

/** A test case that both passed and failed on the same commit, environment and steps, with the two runs. */
export interface FlakyCase {
  testCase: string;
  environment: string;
  stepsHash: string;
  commit: string;
  passed: { runId: string; at: Date };
  failed: { runId: string; at: Date; status: string; classification: string | null };
}

export interface TrustFigures {
  environment: string;
  runs: number;
  /** Runs that gave a result to rely on: passed or failed, and not failed only because the environment did. */
  reliableRuns: number;
  flakyCases: number;
  /** Failures (failed or error) by classification, `unknown` without one, most first. */
  failuresByClass: { classification: string; count: number }[];
  cases: number;
  cancelledCases: number;
}

export type WasteProposal =
  | { kind: 'always_cancelled'; testCase: string; runs: number }
  | { kind: 'duplicate'; testCases: string[]; stepsHash: string };

export type ProposalKind = WasteProposal['kind'];
export const PROPOSAL_KINDS: readonly ProposalKind[] = ['always_cancelled', 'duplicate'];
/** The longest reason an editor may give for ignoring a proposal. */
export const MAX_IGNORE_REASON = 200;

/** What names a proposal while it stays the same: the test case never reaching a result, or the steps hash repeated. */
export const proposalSubject = (p: WasteProposal): string => (p.kind === 'always_cancelled' ? p.testCase : p.stepsHash);

export interface SlowCase {
  testCase: string;
  runs: number;
  medianMs: number;
}

const DAY_MS = 86_400_000;

/** The start of the window that ends at `now`. */
export const windowStart = (now: Date, days = TRUST_WINDOW_DAYS): Date => new Date(now.getTime() - days * DAY_MS);

const isFailure = (o: { status: string }) => o.status === 'failed' || o.status === 'error';
/** A failure the test is to blame for, as far as the run can tell: not the environment's or a dependency's. */
const isTestFailure = (o: CaseObservation) => isFailure(o) && !(o.classification && ENVIRONMENT_NOISE.has(o.classification));
const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const caseKey = (environment: string, testCase: string, stepsHash: string) => JSON.stringify([environment, testCase, stepsHash]);

/**
 * Decision 2: a test case is flaky when, inside the window, the same test case with the same steps (a known hash on
 * both) on the same commit in the same environment both passed and failed. A failure classed as the environment's or
 * a dependency's does not count, and a run without a commit or a case without a hash proves nothing. One mark per test
 * case, environment and steps, with the newest such pair as its evidence.
 */
export function flakyCases(observations: CaseObservation[], now: Date, days = TRUST_WINDOW_DAYS): FlakyCase[] {
  const since = windowStart(now, days);
  const groups = new Map<string, CaseObservation[]>();
  for (const o of observations) {
    if (!o.commit || !o.stepsHash || o.uploadedAt < since || o.uploadedAt > now) continue;
    const key = JSON.stringify([o.environment, o.testCase, o.stepsHash, o.commit]);
    const list = groups.get(key);
    if (list) list.push(o);
    else groups.set(key, [o]);
  }
  const found = new Map<string, FlakyCase>();
  for (const list of groups.values()) {
    const newest = (pick: (o: CaseObservation) => boolean) =>
      list.filter(pick).sort((a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime() || byCode(b.runId, a.runId))[0];
    const passed = newest((o) => o.status === 'passed');
    const failed = newest(isTestFailure);
    if (!passed || !failed) continue;
    const mark: FlakyCase = {
      testCase: failed.testCase,
      environment: failed.environment,
      stepsHash: failed.stepsHash!,
      commit: failed.commit!,
      passed: { runId: passed.runId, at: passed.uploadedAt },
      failed: { runId: failed.runId, at: failed.uploadedAt, status: failed.status, classification: failed.classification },
    };
    const key = caseKey(mark.environment, mark.testCase, mark.stepsHash);
    const prev = found.get(key);
    const latest = (f: FlakyCase) => Math.max(f.passed.at.getTime(), f.failed.at.getTime());
    if (!prev || latest(mark) > latest(prev)) found.set(key, mark);
  }
  return [...found.values()].sort((a, b) => byCode(a.environment, b.environment) || byCode(a.testCase, b.testCase));
}

/**
 * The answer to an upload (decision 5): the test cases that failed in this run (not because of the environment) and
 * were already flaky before it, in the same environment with the same steps. Only earlier runs count, so the run
 * cannot mark itself; `qa` puts these into `failures[].flaky` of `tests.completed`.
 */
export function knownFlaky(run: { id: string; environment: string; uploadedAt: Date }, cases: CaseObservation[], earlier: CaseObservation[]): string[] {
  const before = earlier.filter((o) => o.runId !== run.id && o.uploadedAt <= run.uploadedAt);
  const marked = new Set(flakyCases(before, run.uploadedAt).map((f) => caseKey(f.environment, f.testCase, f.stepsHash)));
  const out = cases.filter((c) => isTestFailure(c) && c.stepsHash && marked.has(caseKey(run.environment, c.testCase, c.stepsHash))).map((c) => c.testCase);
  return [...new Set(out)].sort(byCode);
}

/**
 * Decision 3: a few figures per environment instead of one score; each can be traced to the runs behind it. A run is
 * reliable when it passed, or failed with at least one failure the environment is not to blame for; an error or a
 * cancelled run is not.
 */
export function trustFigures(runs: RunBrief[], observations: CaseObservation[], now: Date, days = TRUST_WINDOW_DAYS): TrustFigures[] {
  const since = windowStart(now, days);
  const inWindow = (d: Date) => d >= since && d <= now;
  const casesOf = new Map<string, CaseObservation[]>();
  for (const o of observations) {
    if (!inWindow(o.uploadedAt)) continue;
    const list = casesOf.get(o.runId);
    if (list) list.push(o);
    else casesOf.set(o.runId, [o]);
  }
  const flaky = flakyCases(observations, now, days);
  const environments = [...new Set(runs.filter((r) => inWindow(r.uploadedAt)).map((r) => r.environment))].sort(byCode);
  return environments.map((environment) => {
    const envRuns = runs.filter((r) => r.environment === environment && inWindow(r.uploadedAt));
    const envCases = envRuns.flatMap((r) => casesOf.get(r.id) ?? []);
    const reliable = envRuns.filter((r) => {
      if (r.status === 'passed') return true;
      if (r.status !== 'failed') return false;
      const failures = (casesOf.get(r.id) ?? []).filter(isFailure);
      return failures.length === 0 || failures.some(isTestFailure);
    });
    const classes = new Map<string, number>();
    for (const c of envCases.filter(isFailure)) classes.set(c.classification ?? 'unknown', (classes.get(c.classification ?? 'unknown') ?? 0) + 1);
    return {
      environment,
      runs: envRuns.length,
      reliableRuns: reliable.length,
      flakyCases: flaky.filter((f) => f.environment === environment).length,
      failuresByClass: [...classes].map(([classification, count]) => ({ classification, count })).sort((a, b) => b.count - a.count || byCode(a.classification, b.classification)),
      cases: envCases.length,
      cancelledCases: envCases.filter((c) => c.status === 'cancelled').length,
    };
  });
}

/**
 * Decision 4: proposals only, from two sure rules. (a) A test case cancelled in every one of at least
 * MIN_RUNS_ALWAYS_CANCELLED runs in the window never reaches a result. (b) Different test cases whose newest steps hash
 * is the same repeat each other. A test that never failed is not proposed: that alone does not prove it useless.
 */
export function wasteProposals(observations: CaseObservation[], now: Date, days = TRUST_WINDOW_DAYS): WasteProposal[] {
  const since = windowStart(now, days);
  const recent = observations.filter((o) => o.uploadedAt >= since && o.uploadedAt <= now);
  const byCase = new Map<string, CaseObservation[]>();
  for (const o of recent) {
    const list = byCase.get(o.testCase);
    if (list) list.push(o);
    else byCase.set(o.testCase, [o]);
  }
  const out: WasteProposal[] = [];
  for (const [testCase, list] of [...byCase].sort((a, b) => byCode(a[0], b[0]))) {
    const runs = new Set(list.map((o) => o.runId)).size;
    if (runs >= MIN_RUNS_ALWAYS_CANCELLED && list.every((o) => o.status === 'cancelled')) out.push({ kind: 'always_cancelled', testCase, runs });
  }
  const latestHash = new Map<string, string>();
  for (const [testCase, list] of byCase) {
    const newest = list.filter((o) => o.stepsHash).sort((a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime() || byCode(b.runId, a.runId))[0];
    if (newest) latestHash.set(testCase, newest.stepsHash!);
  }
  const byHash = new Map<string, string[]>();
  for (const [testCase, hash] of latestHash) byHash.set(hash, [...(byHash.get(hash) ?? []), testCase]);
  for (const [stepsHash, testCases] of [...byHash].sort((a, b) => byCode(a[0], b[0]))) {
    if (testCases.length > 1) out.push({ kind: 'duplicate', testCases: testCases.sort(byCode), stepsHash });
  }
  return out;
}

/** The slowest test cases (median duration) that never failed in the window: cost to see, not a verdict. */
export function slowestNeverFailed(observations: CaseObservation[], now: Date, days = TRUST_WINDOW_DAYS, limit = SLOWEST_SHOWN): SlowCase[] {
  const since = windowStart(now, days);
  const byCase = new Map<string, CaseObservation[]>();
  for (const o of observations) {
    if (o.uploadedAt < since || o.uploadedAt > now) continue;
    const list = byCase.get(o.testCase);
    if (list) list.push(o);
    else byCase.set(o.testCase, [o]);
  }
  const out: SlowCase[] = [];
  for (const [testCase, list] of byCase) {
    if (list.some(isFailure)) continue;
    const durations = list.filter((o) => o.status === 'passed' && o.durationMs !== null).map((o) => o.durationMs!).sort((a, b) => a - b);
    if (!durations.length) continue;
    const mid = Math.floor(durations.length / 2);
    const medianMs = durations.length % 2 ? durations[mid]! : Math.round((durations[mid - 1]! + durations[mid]!) / 2);
    out.push({ testCase, runs: new Set(list.map((o) => o.runId)).size, medianMs });
  }
  return out.sort((a, b) => b.medianMs - a.medianMs || byCode(a.testCase, b.testCase)).slice(0, limit);
}
