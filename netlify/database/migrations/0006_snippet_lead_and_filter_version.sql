-- A list item that states a bare number can carry the line above it ("Limits:").
ALTER TABLE snippets ADD COLUMN lead TEXT;

-- Which version of the filter and readers turned a page into snippets. A newer version re-reads the page.
ALTER TABLE pages ADD COLUMN filter_version INTEGER NOT NULL DEFAULT 1;
