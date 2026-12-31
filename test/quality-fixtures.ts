import type { FastifyInstance } from 'fastify';
import { PUBLIC } from './web-fixtures.ts';

/** A test case of a fixture run; `hash` goes to fingerprint.test_cases, `classification` to its failure. */
export interface FixtureCase {
  id: string;
  status: string;
  hash?: string;
  classification?: string;
  durationMs?: number;
}

/** A results.json as `qa test` writes it (qa_schemas.results.ExecutionReport, schema_version 1), with overrides. */
export function results(over: { id?: string; project?: string; environment?: string; status?: string; finished?: string; tags?: string[]; cases?: FixtureCase[] } = {}) {
  const cases = over.cases ?? [{ id: 'login.ok', status: 'passed' }, { id: 'login.wrong-password', status: 'failed' }];
  return {
    schema_version: 1,
    execution: {
      id: over.id ?? 'ex-20261214-0001', project_id: over.project ?? 'shop', specification_id: 'login.successful-login', plan_id: 'plan-1',
      mode: 'fe', category: 'functional', environment: over.environment ?? 'qa', status: over.status ?? 'failed',
      created_at: '2026-12-14T10:00:00+00:00', started_at: '2026-12-14T10:00:01+00:00', finished_at: over.finished ?? '2026-12-14T10:00:31.500000+00:00', rerun_of: null,
    },
    source: { path: 'scenarios/login.feature', feature: 'Login', scenario: 'Successful login', line: 3, content_hash: `sha256:${'a'.repeat(64)}` },
    tags: over.tags ?? ['smoke', 'PAY-124', 'PAY-124:AC-2'],
    mocked: [],
    fingerprint: { value: `sha256:${'b'.repeat(64)}`, parts: {}, test_cases: Object.fromEntries(cases.filter((c) => c.hash).map((c) => [c.id, c.hash])), versions: {}, repositories: {} },
    results: cases.map((c) => ({
      test_case_id: c.id, name: c.id, status: c.status, duration_ms: c.durationMs ?? 10, steps: [], steps_total: 2,
      failure: c.status === 'failed' || c.classification ? { classification: c.classification ?? 'assertion', message: 'expected <b>200</b>' } : null,
      evidence: [], notes: [], unique: null,
    })),
    failure: null,
    cleanup_errors: [],
  };
}

export const upload = (over: Parameters<typeof results>[0] = {}, extra: Record<string, unknown> = {}) => ({
  results: results(over),
  report_html: '<!doctype html><html><body><h1>Report</h1></body></html>',
  junit_xml: '<testsuites/>',
  context: { repo: 'acme/shop', commit: 'abc1234', change: 'CHG-12', items: ['PAY-125'], started_by: { name: 'Ola Nowak', id: 's-1', kind: 'human' } },
  ...extra,
});

export const send = (app: FastifyInstance, token: string | null, payload: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: '/api/v1/executions', headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) }, payload: payload as object });

/** A form as a browser on this origin sends it, with the session's cookie. */
export const post = (app: FastifyInstance, cookie: string, url: string, fields: Record<string, string>, origin = PUBLIC) =>
  app.inject({
    method: 'POST', url, payload: new URLSearchParams(fields).toString(),
    headers: { cookie: `dq_session=${cookie}`, origin, 'content-type': 'application/x-www-form-urlencoded' },
  });
