-- Fixes we or readers reported upstream, tracked from GitHub. A row with no card belongs to the list kept in src/data.
-- Safe to run again.
ALTER TABLE fixes ALTER COLUMN clash_id DROP NOT NULL;
ALTER TABLE fixes ADD COLUMN IF NOT EXISTS upstream_key TEXT;
ALTER TABLE fixes ADD COLUMN IF NOT EXISTS site_domain TEXT;
ALTER TABLE fixes ADD COLUMN IF NOT EXISTS what TEXT;
ALTER TABLE fixes ADD COLUMN IF NOT EXISTS review_etag TEXT;
ALTER TABLE fixes ADD COLUMN IF NOT EXISTS poll_error TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS fixes_upstream_key ON fixes (upstream_key) WHERE upstream_key IS NOT NULL;
-- a row without a card needs its key, so the unique (card, link) index only applies to rows with a card
DROP INDEX IF EXISTS fixes_clash_url_key;
CREATE UNIQUE INDEX IF NOT EXISTS fixes_clash_url_key ON fixes (clash_id, url) WHERE clash_id IS NOT NULL;
