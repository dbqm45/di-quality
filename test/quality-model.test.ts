import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UploadError, hashToken, isUploadToken, newUploadToken, parseUpload, projectProblem } from '../src/quality/model.ts';
import { results, upload } from './quality-fixtures.ts';

const refused = (body: unknown, status: number, message: RegExp) =>
  assert.throws(() => parseUpload(body), (e: unknown) => e instanceof UploadError && e.status === status && message.test(e.message));

test('a run as qa writes it gives its record, its files and the criteria its tags name', () => {
  const u = parseUpload(upload());
  assert.equal(u.projectId, 'shop');
  assert.deepEqual(u.record.counts, { total: 2, passed: 1, failed: 1, errored: 0, skipped: 0 });
  assert.equal(u.record.status, 'failed');
  assert.equal(u.record.environment, 'qa');
  assert.equal(u.record.scenario, 'Successful login');
  assert.equal(u.record.durationMs, 30_500);
  assert.equal(u.record.commit, 'abc1234');
  assert.equal(u.record.startedBy, 'Ola Nowak');
  assert.deepEqual(u.record.items, ['PAY-125', 'PAY-124'], 'the items sent and the keys of the tags');
  assert.deepEqual(u.files.map((f) => f.name), ['results.json', 'report.html', 'junit.xml']);
  assert.deepEqual(JSON.parse(u.files[0]!.bytes.toString()), results(), 'results.json kept as it came');
  assert.deepEqual(u.criteria, [
    { storyKey: 'PAY-124', criterion: 'AC-2', testCase: 'login.ok', status: 'passed' },
    { storyKey: 'PAY-124', criterion: 'AC-2', testCase: 'login.wrong-password', status: 'failed' },
  ]);
});

test('optional parts may be left out: no JUnit, no context, a file from before schema_version and tags existed', () => {
  const r = results();
  const old: Record<string, unknown> = { ...r };
  delete old.schema_version;
  delete old.tags;
  const u = parseUpload({ results: old, report_html: '<html></html>' });
  assert.deepEqual(u.files.map((f) => f.name), ['results.json', 'report.html']);
  assert.deepEqual(u.criteria, []);
  assert.equal(u.record.repo, null);
});

test('what this service cannot read is refused before anything is kept', () => {
  refused({ ...upload(), results: { ...results(), schema_version: 2 } }, 422, /schema_version 2 is not supported; this service reads 1/);
  refused(upload({ status: 'running' }), 422, /has not finished/);
  refused(upload({ project: 'Shop!' }), 400, /results.execution.project_id/);
  refused(upload({ id: '../x' }), 400, /results.execution.id/);
  refused(upload({ tags: ['<script>'] }), 400, /tag/);
  refused(upload({ cases: [{ id: 'a', status: 'pending' }] }), 400, /not a final status/);
  refused({ ...upload(), report_html: '' }, 400, /report_html/);
  refused({ ...upload(), extra: 1 }, 400, /unknown fields: extra/);
  refused({ ...upload(), context: { commit: 'HEAD' } }, 400, /context.commit/);
  refused({ ...upload(), context: { items: ['pay-1'] } }, 400, /context.items/);
  refused({ ...upload(), context: { token: 'x' } }, 400, /unknown fields in context: token/);
  const r = results();
  refused({ ...upload(), results: { ...r, execution: { ...r.execution, finished_at: '2026-12-14 10:00' } } }, 400, /finished_at/);
  refused([], 400, /JSON object/);
});

test('upload tokens: shown once, kept as a SHA-256, recognised by their shape', () => {
  const t = newUploadToken();
  assert.match(t.value, /^dqu_[A-Za-z0-9_-]{43}$/);
  assert.equal(t.hash, hashToken(t.value));
  assert.notEqual(newUploadToken().value, t.value);
  assert.ok(isUploadToken(t.value));
  assert.ok(!isUploadToken('dqu_short'));
  assert.ok(!isUploadToken(`shps_${'a'.repeat(43)}`));
});

test("a project's id is qa.yaml's project.id; its name 1–100 characters", () => {
  assert.equal(projectProblem({ slug: 'shop', name: 'Shop' }), null);
  assert.match(projectProblem({ slug: 'Shop', name: 'Shop' })!, /lowercase/);
  assert.match(projectProblem({ slug: 'shop', name: '  ' })!, /1–100/);
});

test('each test case is kept with its result, failure class, duration and steps hash; other shapes are null (DV8)', () => {
  const body = upload({
    cases: [
      { id: 'login.ok', status: 'passed', hash: 'sha256:aa', durationMs: 12.6 },
      { id: 'login.wrong-password', status: 'failed', hash: 'sha256:bb', classification: 'application_bug' },
      { id: 'login.slow', status: 'error', classification: 'environment_error' },
      { id: 'login.ok', status: 'failed' },
    ],
  });
  body.results.results[2]!.duration_ms = -5;
  assert.deepEqual(parseUpload(body).cases, [
    { testCase: 'login.ok', status: 'passed', classification: null, durationMs: 13, stepsHash: 'sha256:aa' },
    { testCase: 'login.wrong-password', status: 'failed', classification: 'application_bug', durationMs: 10, stepsHash: 'sha256:bb' },
    { testCase: 'login.slow', status: 'error', classification: 'environment_error', durationMs: null, stepsHash: null },
  ]);
  const odd = upload({ cases: [{ id: 'x.y', status: 'failed', classification: 'Not A Class!' }] }) as { results: Record<string, any> };
  odd.results.fingerprint.test_cases = { 'x.y': 42 };
  odd.results.execution.rerun_of = 'ex-20261213-0009';
  const u = parseUpload(odd);
  assert.deepEqual(u.cases, [{ testCase: 'x.y', status: 'failed', classification: null, durationMs: 10, stepsHash: null }]);
  assert.equal(u.record.rerunOf, 'ex-20261213-0009');
  assert.equal(parseUpload(upload()).record.rerunOf, null);
  const proto = upload({ cases: [{ id: 'constructor', status: 'passed' }] });
  assert.equal(parseUpload(proto).cases[0]!.stepsHash, null, 'a name every object has is not a hash');
});
