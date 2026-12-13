-- One live check per domain at a time, and the whole decision to start a check taken under one lock.

-- Any extra active rows for a domain (older than the newest) are closed first so the index can be made.
UPDATE live_checks SET status = 'failed', error = 'replaced by a newer check', finished_at = NOW()
WHERE status IN ('queued', 'running')
  AND id NOT IN (SELECT max(id) FROM live_checks WHERE status IN ('queued', 'running') GROUP BY domain);

CREATE UNIQUE INDEX IF NOT EXISTS live_checks_one_active_per_domain ON live_checks (domain) WHERE status IN ('queued', 'running');

-- Decides and records a start in one step. The advisory lock makes two requests that arrive together take turns; each statement
-- below reads the rows the other request has just written.
CREATE OR REPLACE FUNCTION start_live_check(
  p_domain text, p_base_url text, p_bucket text, p_now timestamptz,
  p_max_running int, p_cap double precision, p_gap_seconds int, p_stale_seconds int
) RETURNS TABLE (out_outcome text, out_id int, out_used double precision)
LANGUAGE plpgsql AS $$
DECLARE
  v_id int;
  v_used double precision;
  v_n int;
  v_stale timestamptz := p_now - make_interval(secs => p_stale_seconds);
BEGIN
  PERFORM pg_advisory_xact_lock(40291);
  SELECT lc.id INTO v_id FROM live_checks lc
    WHERE lc.domain = p_domain AND lc.status IN ('queued', 'running') AND lc.created_at > v_stale ORDER BY lc.id DESC LIMIT 1;
  IF v_id IS NOT NULL THEN
    RETURN QUERY SELECT 'joined'::text, v_id, 0::double precision;
    RETURN;
  END IF;
  SELECT COALESCE(b.credits_used, 0) INTO v_used FROM budget b WHERE b.day::text = to_char(p_now AT TIME ZONE 'UTC', 'YYYY-MM-DD');
  v_used := COALESCE(v_used, 0);
  IF v_used >= p_cap THEN
    RETURN QUERY SELECT 'budget'::text, 0, v_used;
    RETURN;
  END IF;
  SELECT count(*)::int INTO v_n FROM live_checks lc WHERE lc.status IN ('queued', 'running') AND lc.created_at > v_stale;
  IF v_n >= p_max_running THEN
    RETURN QUERY SELECT 'busy'::text, 0, v_used;
    RETURN;
  END IF;
  IF p_bucket IS NOT NULL AND EXISTS (SELECT 1 FROM live_checks lc WHERE lc.bucket = p_bucket AND lc.created_at > p_now - make_interval(secs => p_gap_seconds)) THEN
    RETURN QUERY SELECT 'visitor'::text, 0, v_used;
    RETURN;
  END IF;
  BEGIN
    INSERT INTO live_checks (domain, base_url, bucket, status, created_at) VALUES (p_domain, p_base_url, p_bucket, 'queued', p_now) RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    SELECT lc.id INTO v_id FROM live_checks lc WHERE lc.domain = p_domain AND lc.status IN ('queued', 'running') ORDER BY lc.id DESC LIMIT 1;
    RETURN QUERY SELECT 'joined'::text, v_id, v_used;
    RETURN;
  END;
  RETURN QUERY SELECT 'started'::text, v_id, v_used;
END $$;
