CREATE TABLE IF NOT EXISTS journal (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  path text NOT NULL,
  body jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  account_id text PRIMARY KEY,
  token_hash char(64) NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL
);
