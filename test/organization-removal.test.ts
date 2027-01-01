import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run } from '../src/db/delete-organization-cli.ts';
import { memoryQualityStore } from '../src/quality/store.ts';
import { memorySessionStore } from '../src/web/sessions.ts';

// The operator's command (step 4 of dbqm45/pdi docs/plan-usuwanie-organizacji.md); the stores' rules are in db.test.ts.
test('delete-organization: refusals, a dry run, the deletion and a second run', async () => {
  const store = memoryQualityStore();
  const sessions = memorySessionStore();
  const at = new Date('2026-12-28T10:00:00.000Z');
  await store.createProject({ organization: 'globex', slug: 'shop', name: 'Shop', createdBy: 'Ola' }, at);
  await store.createProject({ organization: 'acme', slug: 'shop', name: 'Shop', createdBy: 'Jan' }, at);
  await sessions.save('s', { sub: 's', name: 'N', csrf: 'c', roles: { globex: ['admin'] }, organization: 'globex', expiresAt: new Date(Date.now() + 60_000) });
  const call = async (args: string[], env: NodeJS.ProcessEnv = { SUITE_ORGANIZATION: 'acme' }) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await run(args, { store, sessions, env, out: (l) => out.push(l), err: (l) => err.push(l) });
    return { code, out: out.map((l) => JSON.parse(l) as Record<string, unknown>), err: err.join('\n') };
  };

  for (const [args, env, message] of [
    [['acme', '--dry-run'], undefined, /default organization/],
    [['globex', '--dry-run'], {}, /SUITE_ORGANIZATION is not set/],
    [['globex', '--confirm', 'globe'], undefined, /--confirm must repeat the alias/],
    [['globex'], undefined, /usage/],
    [['globex', '--dry-run', '--confirm', 'globex'], undefined, /usage/],
    [['--dry-run'], undefined, /usage/],
    [['Globex', '--dry-run'], undefined, /lowercase/],
  ] as const) {
    const r = await call([...args], env);
    assert.deepEqual([r.code, message.test(r.err)], [2, true], `${args.join(' ')}: ${r.err}`);
  }

  const dry = await call(['globex', '--dry-run']);
  assert.deepEqual([dry.code, dry.out], [0, [{ organization: 'globex', dryRun: true, projects: 1, tokens: 0, executions: 0, events: 1, definitionTokens: 0, sessionsEnded: 1, sessionsNarrowed: 0 }]]);
  assert.equal((await store.projects('globex')).length, 1);

  const done = await call(['globex', '--confirm', 'globex']);
  assert.deepEqual([done.code, done.out[0]!.dryRun, done.out[0]!.projects, done.out[0]!.sessionsEnded], [0, false, 1, 1]);
  assert.deepEqual(await store.projects('globex'), []);
  assert.equal((await store.projects('acme')).length, 1);
  assert.equal(sessions.sessions.size, 0);

  const again = await call(['globex', '--confirm', 'globex']);
  assert.equal(again.code, 0);
  assert.match(again.err, /nothing of globex was left/);
});
