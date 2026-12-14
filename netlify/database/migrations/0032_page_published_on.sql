-- The date a page says it was published, from its own metadata (a blog post, a changelog entry). A page with one is a dated page.
ALTER TABLE pages ADD COLUMN IF NOT EXISTS published_on DATE;
