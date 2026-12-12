-- Candidate pairs, jury votes and the clashes they produce.

CREATE TABLE pairs (
  id             SERIAL PRIMARY KEY,
  fact_a         INTEGER NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
  fact_b         INTEGER NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
  values_differ  BOOLEAN NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (fact_a, fact_b)
);

CREATE TABLE votes (
  id          SERIAL PRIMARY KEY,
  pair_id     INTEGER NOT NULL REFERENCES pairs(id) ON DELETE CASCADE,
  model       TEXT NOT NULL,
  same_fact   BOOLEAN NOT NULL,
  conflict    BOOLEAN NOT NULL,
  reason      TEXT,
  ms          INTEGER,
  tokens_in   INTEGER,
  tokens_out  INTEGER,
  UNIQUE (pair_id, model)
);

CREATE TABLE clashes (
  id                 SERIAL PRIMARY KEY,
  pair_id            INTEGER NOT NULL UNIQUE REFERENCES pairs(id) ON DELETE CASCADE,
  verdict            TEXT NOT NULL CHECK (verdict IN ('red', 'grey')),
  strength           TEXT CHECK (strength IN ('3of3', '2of3')),
  first_seen         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at        TIMESTAMPTZ,
  hand_checked       BOOLEAN NOT NULL DEFAULT FALSE,
  newer_source_url   TEXT,
  fix_text           TEXT
);
