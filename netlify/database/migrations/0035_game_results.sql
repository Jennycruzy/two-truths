-- One row per finished game: only the share of rounds that were right, so a player can be told how they did against the others.
-- No personal data is stored.
CREATE TABLE IF NOT EXISTS game_results (
  id      SERIAL PRIMARY KEY,
  rounds  INTEGER NOT NULL CHECK (rounds BETWEEN 1 AND 20),
  score   INTEGER NOT NULL CHECK (score BETWEEN 0 AND 20),
  pct     INTEGER NOT NULL CHECK (pct BETWEEN 0 AND 100),
  at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS game_results_pct_idx ON game_results (pct);
