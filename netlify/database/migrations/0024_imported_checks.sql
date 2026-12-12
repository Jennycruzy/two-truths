-- The hand checks a copy has already brought from a source, by the source's own key. A later copy of the same source skips them
-- even when the target has since moved the check to a newer key, so a second copy never adds a check under an older key.
-- Safe to run again.
CREATE TABLE IF NOT EXISTS imported_checks (
  source   TEXT NOT NULL,
  site_id  INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  pair_key TEXT NOT NULL,
  PRIMARY KEY (source, site_id, pair_key)
);
