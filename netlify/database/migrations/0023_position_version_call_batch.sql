-- Which version of the position rules placed a fact's own number (0 = before positions were redone by clause and column).
-- Facts below the current version are placed again and the hand checks keyed by their old places are moved, not dropped.
-- Model calls of a copy are tagged with its batch like every other copied row. Safe to run again.
ALTER TABLE facts ADD COLUMN IF NOT EXISTS pos_version SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE model_calls ADD COLUMN IF NOT EXISTS import_batch INTEGER REFERENCES import_batches(id) ON DELETE SET NULL;

-- The key every pair had before its facts were placed again; kept until the hand checks are moved to the new keys.
CREATE TABLE IF NOT EXISTS pair_keys_before (
  pair_id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL,
  k       TEXT NOT NULL
);
