-- Where each fact's own number sits in its quote (worked out by code), so two facts that share one quote and one number keep
-- their own hand checks. Also: the import batch a copied row came in with (empty once published), the cursor a pairing run
-- that stopped early resumes from, and whether an import map entry had its two facts swapped to keep a pair in order.
ALTER TABLE facts ADD COLUMN IF NOT EXISTS value_pos INTEGER;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS value_occ INTEGER;

ALTER TABLE sites ADD COLUMN IF NOT EXISTS pair_cursor TEXT;
ALTER TABLE sites DROP COLUMN IF EXISTS copying_since;

ALTER TABLE import_map ADD COLUMN IF NOT EXISTS flipped BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS import_batches (
  id            SERIAL PRIMARY KEY,
  source        TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_at  TIMESTAMPTZ,
  abandoned_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS import_batches_open_idx ON import_batches (source) WHERE published_at IS NULL AND abandoned_at IS NULL;

CREATE TABLE IF NOT EXISTS import_locks (
  site_id   INTEGER PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  batch_id  INTEGER NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  since     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE sites    ADD COLUMN IF NOT EXISTS import_batch INTEGER REFERENCES import_batches(id) ON DELETE SET NULL;
ALTER TABLE pages    ADD COLUMN IF NOT EXISTS import_batch INTEGER REFERENCES import_batches(id) ON DELETE SET NULL;
ALTER TABLE facts    ADD COLUMN IF NOT EXISTS import_batch INTEGER REFERENCES import_batches(id) ON DELETE SET NULL;
ALTER TABLE pairs    ADD COLUMN IF NOT EXISTS import_batch INTEGER REFERENCES import_batches(id) ON DELETE SET NULL;
ALTER TABLE clashes  ADD COLUMN IF NOT EXISTS import_batch INTEGER REFERENCES import_batches(id) ON DELETE SET NULL;
ALTER TABLE scans    ADD COLUMN IF NOT EXISTS import_batch INTEGER REFERENCES import_batches(id) ON DELETE SET NULL;
ALTER TABLE runs     ADD COLUMN IF NOT EXISTS import_batch INTEGER REFERENCES import_batches(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS facts_batch_idx ON facts (import_batch) WHERE import_batch IS NOT NULL;
CREATE INDEX IF NOT EXISTS pages_batch_idx ON pages (import_batch) WHERE import_batch IS NOT NULL;
CREATE INDEX IF NOT EXISTS pairs_batch_idx ON pairs (import_batch) WHERE import_batch IS NOT NULL;
CREATE INDEX IF NOT EXISTS clashes_batch_idx ON clashes (import_batch) WHERE import_batch IS NOT NULL;

-- A hand check key side: page, quote, where the fact's own number sits (and which of several equal ones), the number, the unit.
-- A fact whose position is not worked out yet falls back to the first place its number appears.
CREATE OR REPLACE FUNCTION hand_check_side3(url TEXT, quote TEXT, value TEXT, pos INTEGER, occ INTEGER, unit_norm TEXT) RETURNS TEXT
LANGUAGE SQL IMMUTABLE AS $$
  SELECT url || E'\t' || q.nq || E'\t'
         || (CASE WHEN pos IS NOT NULL THEN pos
                  WHEN q.tok IS NULL THEN 0
                  ELSE COALESCE(NULLIF(strpos(q.nq, q.tok), 0), NULLIF(strpos(q.nq, replace(q.tok, ',', '')), 0), 0) END)::text
         || ':' || COALESCE(occ, 0)::text
         || E'\t' || COALESCE(replace(q.tok, ',', ''), regexp_replace(lower(COALESCE(value, '')), '\s+', ' ', 'g'))
         || E'\t' || COALESCE(unit_norm, '')
  FROM (SELECT regexp_replace(lower(COALESCE(quote, '')), '\s+', ' ', 'g') AS nq, hand_check_value_token(value) AS tok) q
$$;
