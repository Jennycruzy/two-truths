-- A site shows on the public pages only when it is published and no copy into it is running. Existing sites are published.
-- An import writes new sites unpublished and marks the sites it touches as being copied, until its last request publishes them.
ALTER TABLE sites ADD COLUMN published_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE sites ADD COLUMN copying_since TIMESTAMPTZ;
