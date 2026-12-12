-- Reader reports ("Not a clash?") and reader-submitted fix links. A report is counted once per caller (a salted hash, never the
-- address); two open reports from different callers hide a card until a person re-checks it. A submitted fix link is stored but
-- never shown until a person approves it. Safe to run again.
ALTER TABLE flags ADD COLUMN IF NOT EXISTS bucket TEXT;
ALTER TABLE flags ADD COLUMN IF NOT EXISTS cleared_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS flags_clash_bucket_key ON flags (clash_id, bucket) WHERE bucket IS NOT NULL;

ALTER TABLE fixes ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE fixes ADD COLUMN IF NOT EXISTS review TEXT;
ALTER TABLE fixes ADD COLUMN IF NOT EXISTS merged_at TIMESTAMPTZ;
ALTER TABLE fixes ADD COLUMN IF NOT EXISTS etag TEXT;
ALTER TABLE fixes ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE fixes ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'visitor';
CREATE UNIQUE INDEX IF NOT EXISTS fixes_clash_url_key ON fixes (clash_id, url);
