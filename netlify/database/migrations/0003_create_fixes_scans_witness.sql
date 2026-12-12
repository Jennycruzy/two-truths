-- Fix tracking, scan runs and witness answers.

CREATE TABLE fixes (
  id          SERIAL PRIMARY KEY,
  clash_id    INTEGER NOT NULL REFERENCES clashes(id) ON DELETE CASCADE,
  url         TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('pr', 'issue', 'form', 'forum')),
  state       TEXT NOT NULL CHECK (state IN ('open', 'approved', 'merged', 'closed', 'pending')),
  checked_at  TIMESTAMPTZ
);
CREATE INDEX fixes_clash_idx ON fixes (clash_id);

CREATE TABLE scans (
  id             SERIAL PRIMARY KEY,
  site_id        INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('live', 'nightly', 'census')),
  started        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended          TIMESTAMPTZ,
  pages_read     INTEGER NOT NULL DEFAULT 0,
  pages_skipped  INTEGER NOT NULL DEFAULT 0,
  facts          INTEGER NOT NULL DEFAULT 0,
  reds           INTEGER NOT NULL DEFAULT 0,
  greys          INTEGER NOT NULL DEFAULT 0,
  credits_used   DOUBLE PRECISION NOT NULL DEFAULT 0
);
CREATE INDEX scans_site_idx ON scans (site_id);

CREATE TABLE witness (
  id           SERIAL PRIMARY KEY,
  clash_id     INTEGER NOT NULL REFERENCES clashes(id) ON DELETE CASCADE,
  model        TEXT NOT NULL,
  question     TEXT NOT NULL,
  answer       TEXT NOT NULL,
  picked_side  TEXT CHECK (picked_side IN ('a', 'b', 'neither')),
  at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (clash_id, model)
);
