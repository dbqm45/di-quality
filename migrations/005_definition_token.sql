-- Step 7 of docs/plan-wielodostepnosc.md: an organization's own DI Definition criteria token (`dit_…`, decision 6 of
-- dbqm45/ci_for_sdlc docs/plan-wielodostepnosc.md). An admin of DI Quality in the organization pastes it; it is kept
-- sealed with QUALITY_TOKEN_KEY (AES-256-GCM, the organization as associated data) and never shown again.
CREATE TABLE definition_tokens (
  organization text PRIMARY KEY,
  sealed text NOT NULL,
  set_by text NOT NULL,
  set_at timestamptz NOT NULL
);
