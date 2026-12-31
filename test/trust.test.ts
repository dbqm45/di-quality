import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MIN_RUNS_ALWAYS_CANCELLED,
  flakyCases,
  knownFlaky,
  slowestNeverFailed,
  trustFigures,
  wasteProposals,
  type CaseObservation,
  type RunBrief,
} from '../src/quality/trust.ts';

const NOW = new Date('2026-12-31T12:00:00Z');
const DAY = 86_400_000;
const daysAgo = (d: number) => new Date(NOW.getTime() - d * DAY);

/** A test case in a run: qa, commit abc1234, steps h1, passed, one day ago, unless said otherwise. */
const obs = (over: Partial<CaseObservation> & { runId: string }): CaseObservation => ({
  uploadedAt: daysAgo(1), environment: 'qa', commit: 'abc1234', testCase: 'login.ok', stepsHash: 'h1', status: 'passed',
  classification: null, durationMs: 100, ...over,
});

test('flaky: passed and failed on the same commit, environment and steps, with the newest pair as evidence', () => {
  const marks = flakyCases([
    obs({ runId: 'r1', uploadedAt: daysAgo(3) }),
    obs({ runId: 'r2', uploadedAt: daysAgo(2), status: 'failed', classification: 'application_bug' }),
    obs({ runId: 'r3', uploadedAt: daysAgo(1) }),
  ], NOW);
  assert.equal(marks.length, 1);
  assert.deepEqual(marks[0], {
    testCase: 'login.ok', environment: 'qa', stepsHash: 'h1', commit: 'abc1234',
    passed: { runId: 'r3', at: daysAgo(1) }, failed: { runId: 'r2', at: daysAgo(2), status: 'failed', classification: 'application_bug' },
  });
  // An error the test is to blame for counts like a failure.
  assert.equal(flakyCases([obs({ runId: 'a' }), obs({ runId: 'b', status: 'error', classification: 'test_implementation_error' })], NOW).length, 1);
});

test('not flaky: another commit, environment or steps, no commit or hash, the environment to blame, or outside the window', () => {
  const pass = obs({ runId: 'p' });
  const fail = (over: Partial<CaseObservation>) => obs({ runId: 'f', status: 'failed', ...over });
  const cases: [string, CaseObservation[]][] = [
    ['another commit', [pass, fail({ commit: 'def5678' })]],
    ['another environment', [pass, fail({ environment: 'prod' })]],
    ['other steps', [pass, fail({ stepsHash: 'h2' })]],
    ['no commit', [obs({ runId: 'p', commit: null }), fail({ commit: null })]],
    ['no hash', [obs({ runId: 'p', stepsHash: null }), fail({ stepsHash: null })]],
    ['environment error', [pass, fail({ status: 'error', classification: 'environment_error' })]],
    ['dependency error', [pass, fail({ classification: 'dependency_error' })]],
    ['cancelled', [pass, fail({ status: 'cancelled' })]],
    ['outside 30 days', [obs({ runId: 'p', uploadedAt: daysAgo(31) }), fail({ uploadedAt: daysAgo(2) })]],
    ['only failures', [fail({}), obs({ runId: 'f2', status: 'failed' })]],
  ];
  for (const [why, list] of cases) assert.deepEqual(flakyCases(list, NOW), [], why);
});

test('one mark per test case, environment and steps, whatever the number of commits it flaked on', () => {
  const list = ['c1aaaaa', 'c2bbbbb'].flatMap((commit, i) => [
    obs({ runId: `p${i}`, commit, uploadedAt: daysAgo(10 - i) }),
    obs({ runId: `f${i}`, commit, status: 'failed', uploadedAt: daysAgo(9 - i) }),
  ]);
  const marks = flakyCases(list, NOW);
  assert.equal(marks.length, 1);
  assert.equal(marks[0]!.commit, 'c2bbbbb', 'the newest pair');
});

test('the upload answer names the failed cases already flaky before this run, never by the run itself', () => {
  const earlier = [obs({ runId: 'r1', uploadedAt: daysAgo(2) }), obs({ runId: 'r2', uploadedAt: daysAgo(1), status: 'failed' })];
  const run = { id: 'r3', environment: 'qa', uploadedAt: NOW };
  const now = (over: Partial<CaseObservation>) => obs({ runId: 'r3', uploadedAt: NOW, commit: 'fff0000', status: 'failed', ...over });
  assert.deepEqual(knownFlaky(run, [now({}), now({ testCase: 'cart.add', stepsHash: 'h9' })], earlier), ['login.ok']);
  assert.deepEqual(knownFlaky(run, [now({ status: 'passed' })], earlier), [], 'it passed this time');
  assert.deepEqual(knownFlaky(run, [now({ stepsHash: 'h2' })], earlier), [], 'its steps changed since');
  assert.deepEqual(knownFlaky(run, [now({ classification: 'environment_error' })], earlier), [], 'this time the environment failed');
  assert.deepEqual(knownFlaky({ ...run, environment: 'prod' }, [now({ environment: 'prod' })], earlier), [], 'another environment');
  // The run's own pass and fail (it is in `earlier` once stored) do not mark it.
  const own = [obs({ runId: 'r3', uploadedAt: NOW, testCase: 'x', status: 'passed' }), obs({ runId: 'r3', uploadedAt: NOW, testCase: 'x', status: 'failed' })];
  assert.deepEqual(knownFlaky(run, own, own), []);
});

test('trust figures per environment: reliable runs, flaky cases, failures by class, cancelled cases', () => {
  const runs: RunBrief[] = [
    { id: 'r1', environment: 'qa', status: 'passed', uploadedAt: daysAgo(3) },
    { id: 'r2', environment: 'qa', status: 'failed', uploadedAt: daysAgo(2) },
    { id: 'r3', environment: 'qa', status: 'failed', uploadedAt: daysAgo(1) },
    { id: 'r4', environment: 'qa', status: 'error', uploadedAt: daysAgo(1) },
    { id: 'r5', environment: 'prod', status: 'cancelled', uploadedAt: daysAgo(1) },
    { id: 'old', environment: 'test', status: 'passed', uploadedAt: daysAgo(40) },
  ];
  const cases = [
    obs({ runId: 'r1', uploadedAt: daysAgo(3) }),
    obs({ runId: 'r2', uploadedAt: daysAgo(2), status: 'failed', classification: 'application_bug' }),
    obs({ runId: 'r3', uploadedAt: daysAgo(1), testCase: 'cart.add', status: 'failed', classification: 'environment_error' }),
    obs({ runId: 'r4', uploadedAt: daysAgo(1), testCase: 'cart.add', status: 'error' }),
    obs({ runId: 'r5', uploadedAt: daysAgo(1), environment: 'prod', status: 'cancelled' }),
  ];
  assert.deepEqual(trustFigures(runs, cases, NOW), [
    { environment: 'prod', runs: 1, reliableRuns: 0, flakyCases: 0, failuresByClass: [], cases: 1, cancelledCases: 1 },
    {
      environment: 'qa', runs: 4, reliableRuns: 2, flakyCases: 1,
      failuresByClass: [{ classification: 'application_bug', count: 1 }, { classification: 'environment_error', count: 1 }, { classification: 'unknown', count: 1 }],
      cases: 4, cancelledCases: 0,
    },
  ]);
});

test('redundant tests are proposals from two sure rules: always cancelled, and the same steps under two names', () => {
  const cancelled = Array.from({ length: MIN_RUNS_ALWAYS_CANCELLED }, (_, i) => obs({ runId: `c${i}`, testCase: 'late.step', status: 'cancelled', stepsHash: null }));
  const fewer = cancelled.slice(1).map((o) => ({ ...o, testCase: 'late.other' }));
  const twins = [obs({ runId: 'a', testCase: 'login.ok', stepsHash: 'same' }), obs({ runId: 'a', testCase: 'login.copy', stepsHash: 'same' })];
  // A hash changed since: only the newest counts.
  const moved = [obs({ runId: 'old', uploadedAt: daysAgo(5), testCase: 'cart.add', stepsHash: 'same' }), obs({ runId: 'new', testCase: 'cart.add', stepsHash: 'h7' })];
  assert.deepEqual(wasteProposals([...cancelled, ...fewer, ...twins, ...moved], NOW), [
    { kind: 'always_cancelled', testCase: 'late.step', runs: MIN_RUNS_ALWAYS_CANCELLED },
    { kind: 'duplicate', testCases: ['login.copy', 'login.ok'], stepsHash: 'same' },
  ]);
  const once = cancelled.map((o, i) => (i === 0 ? { ...o, status: 'passed' } : o));
  assert.deepEqual(wasteProposals(once, NOW), [], 'reached a result once');
});

test('the slowest tests that never failed are shown as cost, by median, and a failure takes a test off the list', () => {
  const list = [
    ...[100, 300, 200].map((d, i) => obs({ runId: `a${i}`, testCase: 'slow', durationMs: d })),
    ...[50, 70].map((d, i) => obs({ runId: `b${i}`, testCase: 'quick', durationMs: d })),
    obs({ runId: 'c0', testCase: 'slowest-but-failed', durationMs: 9000 }),
    obs({ runId: 'c1', testCase: 'slowest-but-failed', status: 'failed', durationMs: 9000 }),
  ];
  assert.deepEqual(slowestNeverFailed(list, NOW), [{ testCase: 'slow', runs: 3, medianMs: 200 }, { testCase: 'quick', runs: 2, medianMs: 60 }]);
  assert.deepEqual(slowestNeverFailed(list, NOW, 30, 1).map((s) => s.testCase), ['slow']);
});
