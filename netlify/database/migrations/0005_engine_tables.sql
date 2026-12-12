-- Columns and tables the fetch, filter, extract and pair stages need.

ALTER TABLE sites DROP CONSTRAINT IF EXISTS sites_source_check;
ALTER TABLE sites ADD CONSTRAINT sites_source_check CHECK (source IN ('llms', 'sitemap', 'both'));
ALTER TABLE sites
  ADD COLUMN base_url TEXT,
  ADD COLUMN md_style TEXT;

ALTER TABLE pages
  ADD COLUMN title TEXT,
  ADD COLUMN content_kind TEXT,
  ADD COLUMN origin TEXT,
  ADD COLUMN http_status INTEGER,
  ADD COLUMN reason_code TEXT,
  ADD COLUMN char_count INTEGER,
  ADD COLUMN snippet_count INTEGER,
  ADD COLUMN snippet_chars INTEGER,
  ADD COLUMN extracted_sha TEXT,
  ADD COLUMN extracted_model TEXT;

-- The snippets kept by the filter, so extraction never needs to fetch a page again.
CREATE TABLE snippets (
  id            SERIAL PRIMARY KEY,
  page_id       INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  page_sha      TEXT NOT NULL,
  idx           INTEGER NOT NULL,
  hash          TEXT NOT NULL,
  kind          TEXT NOT NULL,
  heading_path  JSONB NOT NULL DEFAULT '[]'::jsonb,
  table_header  TEXT,
  text          TEXT NOT NULL,
  text_offset   INTEGER NOT NULL,
  UNIQUE (page_id, idx)
);
CREATE INDEX snippets_hash_idx ON snippets (page_sha, hash);

-- One row can hold several facts (a table row with a value per plan), so the quote alone is not unique.
ALTER TABLE facts DROP CONSTRAINT IF EXISTS facts_page_sha_quote_key;
ALTER TABLE facts
  ADD COLUMN value_text    TEXT,
  ADD COLUMN value_hi      DOUBLE PRECISION,
  ADD COLUMN value_norm_hi DOUBLE PRECISION,
  ADD COLUMN qualifier     TEXT,
  ADD COLUMN dimension     TEXT,
  ADD COLUMN snippet_hash  TEXT;
CREATE UNIQUE INDEX facts_identity_idx ON facts (page_sha, quote, attribute, COALESCE(scope, ''), COALESCE(value_text, ''));

ALTER TABLE pairs
  ADD COLUMN kind        TEXT NOT NULL DEFAULT 'differs',
  ADD COLUMN match_level TEXT,
  ADD COLUMN note        TEXT,
  ADD COLUMN site_id     INTEGER REFERENCES sites(id) ON DELETE CASCADE;

-- Model output kept by (page text hash, snippet hash, model) so nothing is sent twice.
CREATE TABLE model_cache (
  page_sha      TEXT NOT NULL,
  snippet_hash  TEXT NOT NULL,
  model         TEXT NOT NULL,
  output        TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (page_sha, snippet_hash, model)
);

-- Every model call with its token counts, for the cost log.
CREATE TABLE model_calls (
  id          SERIAL PRIMARY KEY,
  run_id      INTEGER,
  model       TEXT NOT NULL,
  purpose     TEXT NOT NULL,
  page_id     INTEGER,
  snippets    INTEGER NOT NULL DEFAULT 0,
  tokens_in   INTEGER NOT NULL DEFAULT 0,
  tokens_out  INTEGER NOT NULL DEFAULT 0,
  ms          INTEGER,
  ok          BOOLEAN NOT NULL,
  retry       BOOLEAN NOT NULL DEFAULT FALSE,
  note        TEXT,
  at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One row per stage run, with the numbers it produced.
CREATE TABLE runs (
  id       SERIAL PRIMARY KEY,
  site_id  INTEGER REFERENCES sites(id) ON DELETE CASCADE,
  stage    TEXT NOT NULL CHECK (stage IN ('crawl', 'extract', 'pair', 'landing')),
  census   BOOLEAN NOT NULL DEFAULT FALSE,
  started  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended    TIMESTAMPTZ,
  stats    JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX runs_site_stage_idx ON runs (site_id, stage, id);

-- Facts shown on the landing page and in the first game round, read from the database.
CREATE TABLE featured (
  slot    TEXT PRIMARY KEY,
  fact_id INTEGER NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
  set_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
