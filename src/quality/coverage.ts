import type { DefinitionCriterion } from './definition.ts';
import type { CriterionCoverage } from './store.ts';

/**
 * A story's acceptance criteria and their latest results per environment (step Q4 of docs/plan-quality-service.pl.md
 * in dbqm45/qa-platform). Pure rules; the story page shows them.
 *
 * - The result of a criterion in an environment comes from the newest run there whose scenario names it
 *   (`@KEY:AC-n`): Passed when every counted test case passed, Failed when one failed or ended in an error. A skipped
 *   or cancelled case does not count; a run with no counted case gives No test, and so does an environment where no
 *   run names the criterion.
 * - With DI Definition's criteria, they come in its order with their text; a criterion the tests name that DI
 *   Definition does not know is listed after them as an unknown criterion. Without DI Definition, the criteria are
 *   those the tests name, by number.
 */

export type Verdict = 'passed' | 'failed' | 'no_test';

/** The verdict of one criterion's test cases in one run. */
export function verdictOf(cases: { status: string }[]): Verdict {
  if (cases.some((c) => c.status === 'failed' || c.status === 'error')) return 'failed';
  return cases.some((c) => c.status === 'passed') ? 'passed' : 'no_test';
}

export interface CoverageCell {
  verdict: Verdict;
  runId: string;
  runAt: Date;
  passed: number;
  failed: number;
}

export interface CoverageRow {
  id: string;
  /** DI Definition's text of the criterion, or null without it. */
  text: string | null;
  /** Whether DI Definition knows the criterion; null when its criteria are not available. */
  known: boolean | null;
  /** Per environment; an environment with no run naming the criterion is absent (No test). */
  cells: Record<string, CoverageCell>;
}

export interface StoryCoverage {
  environments: string[];
  rows: CoverageRow[];
}

const numberOf = (id: string) => Number(/(\d+)$/.exec(id)?.[1] ?? 0);
const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function storyCoverage(criteria: DefinitionCriterion[] | null, coverage: CriterionCoverage[]): StoryCoverage {
  const environments = [...new Set(coverage.map((c) => c.environment))].sort(byCode);
  const cellsOf = (id: string): Record<string, CoverageCell> => {
    const cells: Record<string, CoverageCell> = {};
    for (const c of coverage.filter((x) => x.criterion === id)) {
      cells[c.environment] = {
        verdict: verdictOf(c.cases),
        runId: c.runId,
        runAt: c.runAt,
        passed: c.cases.filter((x) => x.status === 'passed').length,
        failed: c.cases.filter((x) => x.status === 'failed' || x.status === 'error').length,
      };
    }
    return cells;
  };
  const named = [...new Set(coverage.map((c) => c.criterion))].sort((a, b) => numberOf(a) - numberOf(b) || byCode(a, b));
  if (!criteria) return { environments, rows: named.map((id) => ({ id, text: null, known: null, cells: cellsOf(id) })) };
  const known = new Set(criteria.map((c) => c.id));
  return {
    environments,
    rows: [
      ...criteria.map((c) => ({ id: c.id, text: c.text, known: true, cells: cellsOf(c.id) })),
      ...named.filter((id) => !known.has(id)).map((id) => ({ id, text: null, known: false, cells: cellsOf(id) })),
    ],
  };
}
