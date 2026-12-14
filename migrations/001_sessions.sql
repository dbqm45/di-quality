-- Browser sessions of people signed in through the suite. Only a SHA-256 of the cookie value is stored; the roles
-- are DI Quality's roles per organization from the access token at sign-in.
CREATE TABLE sessions (
    id_hash text PRIMARY KEY,
    sub text NOT NULL,
    name text NOT NULL,
    roles jsonb NOT NULL,
    csrf text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);

CREATE INDEX sessions_expires_at ON sessions (expires_at);
