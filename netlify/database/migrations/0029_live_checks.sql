-- A live check a visitor starts from the check page, and the Netlify AI Gateway calls it makes, in order, for the page to show.
CREATE TABLE IF NOT EXISTS live_checks (
  id           SERIAL PRIMARY KEY,
  domain       TEXT NOT NULL,
  base_url     TEXT NOT NULL,
  bucket       TEXT,
  status       TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  stage        TEXT,
  note         TEXT,
  pages_total  INTEGER NOT NULL DEFAULT 0,
  pages_listed INTEGER NOT NULL DEFAULT 0,
  site_id      INTEGER,
  cost_usd     DOUBLE PRECISION NOT NULL DEFAULT 0,
  credits      DOUBLE PRECISION NOT NULL DEFAULT 0,
  calls        INTEGER NOT NULL DEFAULT 0,
  error        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at   TIMESTAMPTZ,
  finished_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS live_checks_domain_idx ON live_checks (domain, id);
CREATE INDEX IF NOT EXISTS live_checks_status_idx ON live_checks (status) WHERE status IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS live_events (
  id        SERIAL PRIMARY KEY,
  check_id  INTEGER NOT NULL REFERENCES live_checks(id) ON DELETE CASCADE,
  kind      TEXT NOT NULL CHECK (kind IN ('stage', 'gateway', 'note')),
  body      JSONB NOT NULL,
  at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS live_events_check_idx ON live_events (check_id, id);
