-- Docs sites, their pages and the facts read from them.

CREATE TABLE sites (
  id             SERIAL PRIMARY KEY,
  domain         TEXT NOT NULL UNIQUE,
  source         TEXT NOT NULL CHECK (source IN ('llms', 'sitemap')),
  page_count     INTEGER NOT NULL DEFAULT 0,
  last_scan_at   TIMESTAMPTZ,
  watched_count  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE pages (
  id            SERIAL PRIMARY KEY,
  site_id       INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  url           TEXT NOT NULL,
  md_url        TEXT,
  sha256        TEXT,
  fetched_at    TIMESTAMPTZ,
  status        TEXT NOT NULL CHECK (status IN ('read', 'not_read')),
  reason        TEXT,
  last_changed  TIMESTAMPTZ,
  UNIQUE (site_id, url)
);
CREATE INDEX pages_site_idx ON pages (site_id);

CREATE TABLE facts (
  id            SERIAL PRIMARY KEY,
  page_id       INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  page_sha      TEXT NOT NULL,
  subject       TEXT NOT NULL,
  attribute     TEXT NOT NULL,
  scope         TEXT,
  value_num     DOUBLE PRECISION,
  unit          TEXT,
  value_norm    DOUBLE PRECISION,
  unit_norm     TEXT,
  quote         TEXT NOT NULL,
  quote_offset  INTEGER,
  model         TEXT NOT NULL,
  extracted_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (page_sha, quote)
);
CREATE INDEX facts_page_idx ON facts (page_id);
CREATE INDEX facts_attribute_idx ON facts (attribute);
