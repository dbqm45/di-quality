-- Step Q2 of docs/plan-quality-service.pl.md (dbqm45/qa-platform): projects of an organization, their upload tokens,
-- the runs `qa` sends and what they keep. Everything of a project goes with it (ON DELETE CASCADE).

-- A project of an organization; `slug` is `project.id` of the team's qa.yaml.
CREATE TABLE projects (
    id bigserial PRIMARY KEY,
    organization text NOT NULL,
    slug text NOT NULL,
    name text NOT NULL,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (organization, slug)
);

-- Upload tokens (dqu_…): shown once, only a SHA-256 kept. They send runs and never read.
CREATE TABLE upload_tokens (
    id bigserial PRIMARY KEY,
    project_id bigint NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    hash text NOT NULL UNIQUE,
    label text NOT NULL,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    last_used_at timestamptz,
    revoked_at timestamptz,
    revoked_by text
);

CREATE INDEX upload_tokens_project ON upload_tokens (project_id);

-- A run as `qa` sent it; (project_id, id) is the run's own id, so sending it again replaces it.
CREATE TABLE executions (
    project_id bigint NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    id text NOT NULL,
    status text NOT NULL,
    environment text NOT NULL,
    scenario text,
    started_at timestamptz,
    finished_at timestamptz,
    duration_ms bigint,
    total integer NOT NULL,
    passed integer NOT NULL,
    failed integer NOT NULL,
    errored integer NOT NULL,
    skipped integer NOT NULL,
    fingerprint text,
    repo text,
    commit text,
    change text,
    items text[] NOT NULL DEFAULT '{}',
    started_by text,
    token_id bigint REFERENCES upload_tokens (id) ON DELETE SET NULL,
    uploaded_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, id)
);

CREATE INDEX executions_newest ON executions (project_id, environment, uploaded_at DESC);
CREATE INDEX executions_uploaded_at ON executions (uploaded_at);

-- The files of a run: results.json, report.html and junit.xml when sent.
CREATE TABLE execution_files (
    project_id bigint NOT NULL,
    execution_id text NOT NULL,
    name text NOT NULL CHECK (name IN ('results.json', 'report.html', 'junit.xml')),
    bytes bytea NOT NULL,
    sha256 text NOT NULL,
    size integer NOT NULL,
    PRIMARY KEY (project_id, execution_id, name),
    FOREIGN KEY (project_id, execution_id) REFERENCES executions (project_id, id) ON DELETE CASCADE
);

-- Which acceptance criteria a run's test cases name (`@KEY:AC-n` tags) and how each ended: the base of step Q4.
CREATE TABLE criterion_results (
    project_id bigint NOT NULL,
    execution_id text NOT NULL,
    story_key text NOT NULL,
    criterion text NOT NULL,
    test_case text NOT NULL,
    status text NOT NULL,
    PRIMARY KEY (project_id, execution_id, story_key, criterion, test_case),
    FOREIGN KEY (project_id, execution_id) REFERENCES executions (project_id, id) ON DELETE CASCADE
);

CREATE INDEX criterion_results_story ON criterion_results (project_id, story_key);

-- What happened in a project: created, tokens created and revoked, runs received. Never a token or a run's content.
CREATE TABLE project_events (
    id bigserial PRIMARY KEY,
    project_id bigint NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    kind text NOT NULL,
    actor text NOT NULL,
    subject text NOT NULL DEFAULT '',
    at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX project_events_project ON project_events (project_id, at DESC);
