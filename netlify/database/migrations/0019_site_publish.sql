-- A site shows on the public pages only when it is published. Existing sites are published; a copy brings new sites in
-- unpublished and publishes them in its last request.
ALTER TABLE sites ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE sites ADD COLUMN IF NOT EXISTS copying_since TIMESTAMPTZ;
