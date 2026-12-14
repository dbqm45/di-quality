-- Step Q4 of docs/plan-quality-service.pl.md (dbqm45/qa-platform): the DI Definition workspace a project's stories
-- are read from. An editor sets it on the project's page; `default` is DI Definition's first workspace.
ALTER TABLE projects ADD COLUMN definition_workspace text NOT NULL DEFAULT 'default';

-- A project's stories and their newest runs come from the items of its runs.
CREATE INDEX executions_items ON executions USING gin (items);
