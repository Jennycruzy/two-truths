-- The numbers the public pages show, worked out at most once a minute however many requests come in.
CREATE TABLE status_cache (
  name        TEXT PRIMARY KEY,
  body        JSONB NOT NULL,
  computed_at TIMESTAMPTZ NOT NULL
);
