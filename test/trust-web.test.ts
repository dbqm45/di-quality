import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PAGE_CSP } from '../src/web/routes.ts';
import { MIN_RUNS_ALWAYS_CANCELLED } from '../src/quality/trust.ts';
import { token } from './helpers.ts';
import { parseUpload } from '../src/quality/model.ts';
import { post, upload } from './quality-fixtures.ts';
import { perOrg, setup, signIn } from './web-fixtures.ts';

/** Signed in with these roles; the form token comes from the store, as the page would hold it. */
async function as(roles: Record<string, string[]>) {
  const s = setup({ accessToken: token({ organization: perOrg(roles) }) });
  const { cookie } = await signIn(s);
  const csrf = [...s.sessions.sessions.values()][0]!.csrf;
  const page = (url: string) => s.app.inject({ url, headers: { cookie: `dq_session=${cookie!}` } });
  return { ...s, page, form: (url: string, fields: Record<string, string>, origin?: string) => post(s.app, cookie!, url, { csrf, ...fields }, origin) };
}

/**
 * A project `shop` of acme with five runs on one commit in qa: `login.ok` passes in some and fails in one (flaky),
 * `login.copy` has its steps (a duplicate), `late.step` is cancelled in all five, `slow.case` always passes slowly.
 * Stored as an upload would store them, so a viewer's page reads the same data.
 */
async function withRuns(roles: Record<string, string[]> = { acme: ['editor'] }) {
  const s = await as(roles);
  const now = new Date();
  const project = await s.store.createProject({ organization: 'acme', slug: 'shop', name: 'Shop <web>', createdBy: 'Ola Nowak' }, now);
  const grant = { project: { id: project.id, organization: 'acme', slug: 'shop' }, tokenId: null, person: 'Ola Nowak' };
  for (const [i, login] of ['passed', 'failed', 'passed', 'passed', 'passed'].entries()) {
    const u = parseUpload(upload({
      id: `ex-${i + 1}`,
      status: login,
      cases: [
        { id: 'login.ok', status: login, hash: 'h1', classification: login === 'failed' ? 'application_bug' : undefined },
        { id: 'login.copy', status: 'passed', hash: 'h1' },
        { id: 'late.step', status: 'cancelled', hash: 'h2' },
        { id: 'slow.case', status: 'passed', hash: 'h3', durationMs: 4000 + i },
      ],
    }));
    await s.store.saveExecution(grant, u.record, u.files, u.criteria, u.cases, new Date(now.getTime() - (5 - i) * 60_000));
  }
  return s;
}

test('the project page leads to Test trust: figures per environment, flaky test cases with their two runs, proposals, cost', async () => {
  const s = await withRuns();
  assert.match((await s.page('/o/acme/p/shop')).body, /<a class="dis-btn" href="\/o\/acme\/p\/shop\/trust">Test trust<\/a>/);
  const res = await s.page('/o/acme/p/shop/trust');
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-security-policy'], PAGE_CSP);
  assert.doesNotMatch(res.body, /<script|style=/);
  assert.match(res.body, /<title>Test trust · Shop &lt;web&gt; · Projects · acme · DI Quality<\/title>/);
  // Figures for qa: 5 runs, 5 reliable (passed, or failed with a test failure), 1 flaky, cancelled 5 of 20.
  const qa = /<tr><th scope="row" class="dq-rowhead"><a href="\/o\/acme\/p\/shop\?env=qa">qa<\/a><\/th>([\s\S]*?)<\/tr>/.exec(res.body)?.[1] ?? '';
  assert.match(qa, /<td>5<\/td>/);
  assert.match(qa, /5 <span class="dis-muted">\(100%\)<\/span>/);
  assert.match(qa, /application_bug<\/span> 1/);
  assert.match(qa, /5 <span class="dis-muted">of 20 \(25%\)<\/span>/);
  // The flaky mark with its evidence: the newest pass and the failure, both on commit abc1234.
  const flaky = res.body.slice(res.body.indexOf('Flaky test cases</h2>'), res.body.indexOf('Proposals: tests'));
  assert.match(flaky, /href="\/o\/acme\/p\/shop\/t\/login\.ok">login\.ok<\/a>/);
  assert.match(flaky, /href="\/o\/acme\/p\/shop\/e\/ex-5"/);
  assert.match(flaky, /href="\/o\/acme\/p\/shop\/e\/ex-2"/);
  assert.match(flaky, /abc1234/);
  assert.doesNotMatch(flaky, /login\.copy|slow\.case/);
  // Proposals: never reaching a result, and the same steps under two names; an editor may ignore each.
  const proposals = res.body.slice(res.body.indexOf('id="proposals"'), res.body.indexOf('Slowest test cases'));
  assert.match(proposals, new RegExp(`late\\.step<\\/a><div class="dis-muted dq-small">Cancelled in all ${MIN_RUNS_ALWAYS_CANCELLED} of its runs`));
  assert.match(proposals, /login\.copy<\/a><br><a class="dis-mono dq-break" href="\/o\/acme\/p\/shop\/t\/login\.ok">login\.ok<\/a>/);
  assert.equal([...proposals.matchAll(/action="\/o\/acme\/p\/shop\/trust\/ignore"/g)].length, 2);
  assert.match(proposals, /proposals only: DI Quality never disables or removes a test/);
  // Cost: the slowest that never failed, by median; a test that failed is not there.
  const slowest = res.body.slice(res.body.indexOf('Slowest test cases'));
  assert.match(slowest, /slow\.case<\/a><\/td><td>5<\/td><td>4 s<\/td>/);
  assert.doesNotMatch(slowest, /login\.ok/);
});

test('a viewer reads Test trust but has no Ignore; their form is refused, as is one from elsewhere', async () => {
  const s = await withRuns({ acme: ['viewer'] });
  const res = await s.page('/o/acme/p/shop/trust');
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /late\.step/);
  assert.doesNotMatch(res.body, /trust\/ignore|trust\/restore/);
  assert.equal((await s.form('/o/acme/p/shop/trust/ignore', { kind: 'always_cancelled', subject: 'late.step', reason: 'x' })).statusCode, 403);
  const editor = await withRuns();
  assert.equal((await editor.form('/o/acme/p/shop/trust/ignore', { kind: 'always_cancelled', subject: 'late.step', reason: 'x' }, 'https://elsewhere.example')).statusCode, 403);
  assert.equal((await editor.store.ignores(1)).length, 0);
});

test('an editor ignores a proposal with a reason, it is listed apart with who and when, and can be listed again', async () => {
  const s = await withRuns();
  const blank = await s.form('/o/acme/p/shop/trust/ignore', { kind: 'always_cancelled', subject: 'late.step', reason: '  ' });
  assert.equal(blank.statusCode, 400);
  assert.match(blank.body, /Say why, in 1–200 characters/);
  assert.equal((await s.form('/o/acme/p/shop/trust/ignore', { kind: 'always_cancelled', subject: 'login.ok', reason: 'x' })).statusCode, 409, 'not proposed');
  assert.equal((await s.form('/o/acme/p/shop/trust/ignore', { kind: 'slowest', subject: 'slow.case', reason: 'x' })).statusCode, 404, 'no such rule');
  const ok = await s.form('/o/acme/p/shop/trust/ignore', { kind: 'always_cancelled', subject: 'late.step', reason: 'Runs only <nightly>' });
  assert.equal(ok.statusCode, 303);
  assert.equal(ok.headers.location, '/o/acme/p/shop/trust#proposals');
  const after = (await s.page('/o/acme/p/shop/trust')).body;
  const open = after.slice(after.indexOf('id="proposals"'), after.indexOf('Ignored proposals'));
  assert.doesNotMatch(open, /late\.step/, 'no longer among the open proposals');
  const ignored = after.slice(after.indexOf('Ignored proposals'), after.indexOf('Slowest test cases'));
  assert.match(ignored, /late\.step/);
  assert.match(ignored, /Runs only &lt;nightly&gt;/);
  assert.match(ignored, /Ola Nowak/);
  assert.match(ignored, /action="\/o\/acme\/p\/shop\/trust\/restore"/);
  assert.match((await s.page('/o/acme/p/shop')).body, /ignored the proposal for <span class="dis-mono">late\.step<\/span>/);
  const restore = await s.form('/o/acme/p/shop/trust/restore', { kind: 'always_cancelled', subject: 'late.step' });
  assert.equal(restore.statusCode, 303);
  assert.doesNotMatch((await s.page('/o/acme/p/shop/trust')).body, /Ignored proposals/);
  assert.match((await s.page('/o/acme/p/shop')).body, /listed again the proposal for <span class="dis-mono">late\.step<\/span>/);
  assert.equal((await s.form('/o/acme/p/shop/trust/restore', { kind: 'always_cancelled', subject: 'late.step' })).statusCode, 404);
  // A duplicate is named by its steps hash.
  assert.equal((await s.form('/o/acme/p/shop/trust/ignore', { kind: 'duplicate', subject: 'h1', reason: 'Kept on purpose' })).statusCode, 303);
  assert.deepEqual((await s.store.ignores(1)).map((i) => [i.kind, i.subject, i.reason]), [['duplicate', 'h1', 'Kept on purpose']]);
});

test("a test case's page: its runs newest first, its flaky mark with the two runs; the run page links to it", async () => {
  const s = await withRuns();
  const res = await s.page('/o/acme/p/shop/t/login.ok');
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-security-policy'], PAGE_CSP);
  assert.doesNotMatch(res.body, /<script|style=/);
  assert.match(res.body, /<h1 class="dis-h1 dq-break">login\.ok<\/h1>/);
  assert.match(res.body, /Flaky in qa/);
  assert.ok(res.body.indexOf('/e/ex-5"') < res.body.lastIndexOf('/e/ex-1"'), 'newest first');
  assert.match(res.body, /application_bug · <a href="\/o\/acme\/p\/shop\/e\/ex-2">the run<\/a>/);
  const steady = (await s.page('/o/acme/p/shop/t/slow.case')).body;
  assert.match(steady, /Not flaky/);
  assert.equal((await s.page('/o/acme/p/shop/t/never.ran')).statusCode, 404);
  assert.equal((await s.page('/o/acme/p/shop/t/Not%20an%20id')).statusCode, 404);
  assert.equal((await s.page('/o/acme/p/nope/t/login.ok')).statusCode, 404);
  assert.match((await s.page('/o/acme/p/shop/e/ex-2')).body, /<a class="dis-mono dq-small" href="\/o\/acme\/p\/shop\/t\/login\.ok">login\.ok<\/a>/);
});

test('a project without runs in the window says so on Test trust; an unknown project is a 404', async () => {
  const s = await as({ acme: ['editor'] });
  await s.form('/o/acme/projects', { name: 'Empty', slug: 'empty' });
  const res = await s.page('/o/acme/p/empty/trust');
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /No runs in the last 30 days/);
  assert.match(res.body, /No proposals/);
  assert.equal((await s.page('/o/acme/p/nope/trust')).statusCode, 404);
});
