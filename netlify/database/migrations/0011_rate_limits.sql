-- A count of requests per caller per time window, for the public JSON routes. The caller is a salted hash of the
-- address that is kept only for the window and deleted soon after; no address is stored.
CREATE TABLE rate_limits (
  bucket       TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  hits         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, window_start)
);
