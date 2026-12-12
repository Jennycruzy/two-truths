-- Which row in this database stands for a row in the database an edition was copied from. A copy matches rows by what they
-- are (a site by its domain, a page by its address, a fact by its text and so on), never by id, and keeps the answer here so
-- the rows that point at them can be placed in the same copy.
CREATE TABLE import_map (
  source     TEXT NOT NULL,
  tbl        TEXT NOT NULL,
  source_id  INTEGER NOT NULL,
  target_id  INTEGER NOT NULL,
  PRIMARY KEY (source, tbl, source_id)
);
