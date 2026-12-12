-- Copying an edition into a site that already has the page: the copy's version of the page (another text, another hash) and
-- its snippets and facts sit beside the target's until the copy is published, when the page row takes the newer version.
-- Safe to run again.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'snippets_page_id_idx_key') THEN
    ALTER TABLE snippets DROP CONSTRAINT snippets_page_id_idx_key;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS snippets_page_sha_idx_key ON snippets (page_id, page_sha, idx);

-- A row that was left out of a copy because the target has a newer version of its page (its children are left out too).
ALTER TABLE import_map ADD COLUMN IF NOT EXISTS skipped BOOLEAN NOT NULL DEFAULT FALSE;

-- Where a copy stands, kept on the target so it can be resumed from any machine.
ALTER TABLE import_batches ADD COLUMN IF NOT EXISTS progress JSONB;

-- The copy's version of a page the target already had, applied when the batch is published.
CREATE TABLE IF NOT EXISTS import_page_swaps (
  batch_id  INTEGER NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  page_id   INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  row       JSONB NOT NULL,
  PRIMARY KEY (batch_id, page_id)
);
