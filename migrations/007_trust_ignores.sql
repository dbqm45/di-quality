-- Step 3 of DV8 (dbqm45/pdi docs/plan-dv8-zaufanie-do-testow.md, decision 4): a proposal of a redundant test that an
-- editor chose to ignore, with who, when and why. Nothing is disabled or removed: the proposal only stops being listed
-- among the open ones until someone shows it again. Goes with its project.
CREATE TABLE trust_ignores (
    project_id bigint NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    -- always_cancelled: subject is the test case; duplicate: subject is the steps hash the test cases share.
    kind text NOT NULL CHECK (kind IN ('always_cancelled', 'duplicate')),
    subject text NOT NULL,
    reason text NOT NULL,
    ignored_by text NOT NULL,
    ignored_at timestamptz NOT NULL,
    PRIMARY KEY (project_id, kind, subject)
);
