-- The plan for moving hand checks to new keys, written in one statement together with the removal of the snapshot it came
-- from, and applied step by step from here: a run that stops part way finds the plan and finishes it. Safe to run again.
CREATE TABLE IF NOT EXISTS hand_check_plan (
  op      TEXT NOT NULL CHECK (op IN ('move', 'duplicate', 'copy', 'conflict')),
  id      INTEGER NOT NULL,
  site_id INTEGER NOT NULL,
  key     TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (op, id, key)
);
