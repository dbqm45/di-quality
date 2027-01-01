// Deletes a suite organization's data in DI Quality (dbqm45/pdi docs/plan-usuwanie-organizacji.md, step 4): its
// projects with their upload tokens, runs, files, results and history, its DI Definition token, and its sessions. The
// suite's operator runs it in the service's container, after DI Identity's `org freeze` and before its `org delete`:
//   node src/db/delete-organization-cli.ts <alias> --dry-run
//   node src/db/delete-organization-cli.ts <alias> --confirm <alias>
// It prints one JSON line of counts (no names, no data) and refuses the default organization (SUITE_ORGANIZATION).
// Exit codes: 0 done (also when nothing was left), 2 refused.
import { pathToFileURL } from 'node:url';
import type { QualityStore } from '../quality/store.ts';
import type { SessionStore } from '../web/sessions.ts';

const ALIAS = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const USAGE = 'usage: delete-organization-cli.ts <alias> --dry-run | --confirm <alias>';

/** Runs the command; returns its exit code. */
export async function run(
  args: string[],
  io: { store: QualityStore; sessions: SessionStore; env: NodeJS.ProcessEnv; out: (line: string) => void; err: (line: string) => void },
): Promise<number> {
  const [alias, ...rest] = args;
  const dryRun = rest.length === 1 && rest[0] === '--dry-run';
  const confirm = rest.length === 2 && rest[0] === '--confirm' ? rest[1] : undefined;
  const home = io.env.SUITE_ORGANIZATION?.trim();
  const refusal =
    !alias || alias.startsWith('--') || (!dryRun && confirm === undefined) ? USAGE
    : !ALIAS.test(alias) ? 'the organization alias is lowercase letters, digits, dot, dash and underscore'
    : !home ? 'SUITE_ORGANIZATION is not set: the default organization must be known to refuse it'
    : alias === home ? `${alias} is the default organization (SUITE_ORGANIZATION): it is never deleted`
    : !dryRun && confirm !== alias ? `--confirm must repeat the alias: --confirm ${alias}`
    : null;
  if (refusal || !alias) {
    io.err(`✗ ${refusal}`);
    return 2;
  }
  const data = await io.store.deleteOrganization(alias, dryRun);
  const sessions = await io.sessions.removeOrganization(alias, dryRun);
  const counts = { ...data, ...sessions };
  io.out(JSON.stringify({ organization: alias, dryRun, ...counts }));
  if (!dryRun && Object.values(counts).every((n) => n === 0)) io.err(`✓ nothing of ${alias} was left in DI Quality`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { loadConfig } = await import('../config.ts');
  const { createPool } = await import('./pool.ts');
  const { postgresQualityStore } = await import('../quality/store.ts');
  const { postgresSessionStore } = await import('../web/sessions.ts');
  // The same settings as the service (the container's environment), as src/db/migrate-cli.ts.
  let pool: ReturnType<typeof createPool> | undefined;
  try {
    pool = createPool(loadConfig());
    process.exitCode = await run(process.argv.slice(2), {
      store: postgresQualityStore(pool),
      sessions: postgresSessionStore(pool),
      env: process.env,
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    });
  } catch (err) {
    console.error(`✗ ${(err as Error).message}`);
    process.exitCode = 1;
  } finally {
    await pool?.end();
  }
}
