-- Step 2 of DV8 (dbqm45/pdi docs/plan-dv8-zaufanie-do-testow.md): every test case of every run, so runs can be compared
-- (flaky tests, test trust, proposals of redundant tests). Repository, commit, environment and upload time come from
-- the run (executions); a run's test cases go with it (retention, a run sent again, a project deleted).

-- The run `qa rerun` repeated, when results.json names one.
ALTER TABLE executions ADD COLUMN rerun_of text;

CREATE TABLE test_results (
    project_id bigint NOT NULL,
    execution_id text NOT NULL,
    test_case text NOT NULL,
    status text NOT NULL,
    classification text,
    duration_ms bigint,
    -- fingerprint.test_cases[<test case>] of results.json: the hash of the case's steps and parameters.
    steps_hash text,
    PRIMARY KEY (project_id, execution_id, test_case),
    FOREIGN KEY (project_id, execution_id) REFERENCES executions (project_id, id) ON DELETE CASCADE
);

CREATE INDEX test_results_case ON test_results (project_id, test_case);

-- Once: the test cases of the runs already kept, read from their stored results.json (checked when they came), the
-- same way src/quality/model.ts reads a new upload: a field of another shape is null.
INSERT INTO test_results (project_id, execution_id, test_case, status, classification, duration_ms, steps_hash)
SELECT f.project_id, f.execution_id, c->>'test_case_id', c->>'status',
       CASE WHEN jsonb_typeof(c->'failure'->'classification') = 'string' AND c->'failure'->>'classification' ~ '^[a-z][a-z0-9_]{0,49}$'
            THEN c->'failure'->>'classification' END,
       CASE WHEN jsonb_typeof(c->'duration_ms') = 'number'
            THEN CASE WHEN (c->>'duration_ms')::numeric BETWEEN 0 AND 1e15 THEN round((c->>'duration_ms')::numeric)::bigint END END,
       CASE WHEN jsonb_typeof(r->'fingerprint'->'test_cases'->(c->>'test_case_id')) = 'string'
             AND length(r->'fingerprint'->'test_cases'->>(c->>'test_case_id')) BETWEEN 1 AND 200
            THEN r->'fingerprint'->'test_cases'->>(c->>'test_case_id') END
FROM execution_files f
CROSS JOIN LATERAL (SELECT convert_from(f.bytes, 'UTF8')::jsonb AS r) j
CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(j.r->'results') = 'array' THEN j.r->'results' ELSE '[]'::jsonb END) AS c
WHERE f.name = 'results.json'
  AND jsonb_typeof(c) = 'object'
  AND jsonb_typeof(c->'test_case_id') = 'string'
  AND c->>'test_case_id' ~ '^[a-z0-9][a-z0-9_.:-]{0,199}$'
  AND c->>'status' IN ('passed', 'failed', 'error', 'cancelled')
ON CONFLICT DO NOTHING;

UPDATE executions e SET rerun_of = j.r->'execution'->>'rerun_of'
FROM execution_files f
CROSS JOIN LATERAL (SELECT convert_from(f.bytes, 'UTF8')::jsonb AS r) j
WHERE f.project_id = e.project_id AND f.execution_id = e.id AND f.name = 'results.json'
  AND jsonb_typeof(j.r->'execution'->'rerun_of') = 'string'
  AND j.r->'execution'->>'rerun_of' ~ '^[a-z0-9][a-z0-9_.:-]{0,199}$';
