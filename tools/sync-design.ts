/**
 * src/web/design/ is a pinned copy of the suite's look (dbqm45/di-contract design/): the tokens, the shared dis-*
 * classes, the application marks, the shared icons and the Inter font files. Never edited here. design/ has no version
 * of its own, so the pin names a commit of di-contract's main (as in DI Identity's console; the
 * redesign plan docs/plan-redesign-suity.md in dbqm45/pdi, step 2).
 *
 *   node tools/sync-design.ts sync  [--source DIR]   # copy FILES from design/ of the pinned commit
 *   node tools/sync-design.ts check [--source DIR]   # compare; exit 1 with the differences
 *
 * --source DIR: a local design/ directory instead of fetching the commit (tests, offline work). Updating: change
 * "commit" in tools/design-pin.json, run sync, run the tests, open a PR. A file in src/web/design/ that FILES does
 * not name is a difference too, and sync removes it. Exit code: 0 consistent or written, 1 differs, 2 bad pin or the
 * commit could not be fetched. Node standard library and git only.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const PIN = join(ROOT, 'tools', 'design-pin.json');
const TARGET = join(ROOT, 'src', 'web', 'design');
/** The applications and the suite have a mark each (the file name is the client id in the suite's identity service). */
export const MARKS = [
  'suite', 'suite-dark', 'di-admin', 'di-agent-factory', 'di-ai-registry', 'di-assistant', 'di-channels', 'di-decision',
  'di-definition', 'di-knowledge', 'di-quality', 'di-release', 'di-release-control', 'di-team', 'sprintdeck',
] as const;
/** The icons of the shared classes: the states of a pill, then the shell's buttons and the AI label. */
export const ICONS = ['ok', 'progress', 'waiting', 'problem', 'neutral', 'menu', 'chevron', 'grid', 'spark'] as const;
/** What the service takes from design/. */
export const FILES = [
  'tokens.css',
  'components.css',
  'fonts/inter-latin.woff2',
  'fonts/inter-latin-ext.woff2',
  'fonts/OFL.txt',
  ...MARKS.map((m) => `marks/${m}.svg`),
  ...ICONS.map((i) => `icons/${i}.svg`),
];

/** Every file under `dir`, as a path relative to it with forward slashes. */
function filesIn(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return (readdirSync(dir, { recursive: true, withFileTypes: true }) as { name: string; parentPath: string; isFile(): boolean }[])
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'))
    .sort();
}

export function readDesignPin(path = PIN): { repo: string; commit: string } {
  const pin = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  if (Object.keys(pin).sort().join(',') !== 'commit,repo') throw new Error('the pin has exactly two keys: repo and commit');
  if (typeof pin.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(pin.repo)) throw new Error('repo is owner/name');
  if (typeof pin.commit !== 'string' || !/^[0-9a-f]{40}$/.test(pin.commit)) throw new Error('commit is a full 40-character sha');
  return { repo: pin.repo, commit: pin.commit };
}

export function designDifferences(source: string, target = TARGET): string[] {
  const listed = FILES.flatMap((f) => {
    const want = join(source, f);
    const have = join(target, f);
    if (!existsSync(want)) return [`not in design/: ${f}`];
    if (!existsSync(have)) return [`missing: src/web/design/${f}`];
    return readFileSync(want).equals(readFileSync(have)) ? [] : [`differs: src/web/design/${f}`];
  });
  return [...listed, ...filesIn(target).filter((f) => !FILES.includes(f)).map((f) => `not pinned: src/web/design/${f}`)];
}

function run(cmd: string, source: string, label: string): number {
  const absent = FILES.filter((f) => !existsSync(join(source, f)));
  if (absent.length) {
    console.log(`✗ ${label}: no ${absent.join(', ')} there`);
    return 2;
  }
  if (cmd === 'sync') {
    for (const f of filesIn(TARGET).filter((x) => !FILES.includes(x))) rmSync(join(TARGET, f));
    for (const f of FILES) {
      mkdirSync(dirname(join(TARGET, f)), { recursive: true });
      copyFileSync(join(source, f), join(TARGET, f));
    }
    console.log(`✓ src/web/design/ written from ${label}`);
    return 0;
  }
  const diff = designDifferences(source);
  if (diff.length) {
    console.log(`✗ src/web/design/ differs from ${label} — do not edit it here (the source is the pinned repo); run sync:`);
    console.log(diff.map((d) => `  - ${d}`).join('\n'));
    return 1;
  }
  console.log(`✓ src/web/design/ matches ${label}`);
  return 0;
}

function main(argv: string[]): number {
  const [cmd, flag, dir] = argv;
  if (cmd !== 'sync' && cmd !== 'check') {
    console.log('usage: node tools/sync-design.ts sync|check [--source DIR]');
    return 2;
  }
  let pin;
  try {
    pin = readDesignPin();
  } catch (err) {
    console.log(`✗ tools/design-pin.json: ${(err as Error).message}`);
    return 2;
  }
  if (flag === '--source' && dir) return run(cmd, resolve(dir), dir);
  const label = `commit ${pin.commit.slice(0, 12)} in ${pin.repo}`;
  const tmp = mkdtempSync(join(tmpdir(), 'design-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: tmp, stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    git('init', '-q');
    git('fetch', '-q', '--depth', '1', `https://github.com/${pin.repo}.git`, pin.commit);
    git('checkout', '-q', 'FETCH_HEAD');
  } catch (err) {
    const stderr = String((err as { stderr?: Buffer }).stderr ?? '').trim().split('\n').at(-1);
    console.log(`✗ could not fetch ${label}: ${stderr || 'git failed'}`);
    rmSync(tmp, { recursive: true, force: true });
    return 2;
  }
  try {
    return run(cmd, join(tmp, 'design'), label);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
