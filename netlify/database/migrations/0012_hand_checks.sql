-- A check by a person of a pair of quotes, kept apart from the clash row. Re-reading a page replaces its facts, pairs and
-- clashes; the check is keyed by the two pages and the two quotes, so it is put back when the same pair comes up again.
CREATE TABLE hand_checks (
  id         SERIAL PRIMARY KEY,
  site_id    INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  pair_key   TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('confirm', 'not_clash')),
  note       TEXT,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (site_id, pair_key)
);

-- The checks made so far.
INSERT INTO hand_checks (site_id, pair_key, kind, note, checked_at)
SELECT pr.site_id,
       LEAST(pa.url || E'\t' || fa.quote, pb.url || E'\t' || fb.quote) || E'\n' || GREATEST(pa.url || E'\t' || fa.quote, pb.url || E'\t' || fb.quote),
       CASE WHEN c.checked_not_clash THEN 'not_clash' ELSE 'confirm' END,
       c.check_note,
       COALESCE(c.hand_checked_at, NOW())
FROM clashes c
JOIN pairs pr ON pr.id = c.pair_id
JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id
JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id
WHERE (c.hand_checked OR c.checked_not_clash) AND pr.site_id IS NOT NULL
ON CONFLICT (site_id, pair_key) DO NOTHING;
