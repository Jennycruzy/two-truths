-- A pair's identity for a person's check: for each side the page, the quote, the attribute, the scope and the value,
-- written the same way every time, with the two sides in a fixed order. A table row quote holds several facts (Free and
-- Pro), so the quote alone does not say which fact was checked.
CREATE FUNCTION hand_check_side(url TEXT, quote TEXT, attribute TEXT, scope TEXT, value TEXT) RETURNS TEXT
LANGUAGE SQL IMMUTABLE AS $$
  SELECT url || E'\t' || regexp_replace(lower(quote), '\s+', ' ', 'g') || E'\t' || regexp_replace(lower(attribute), '\s+', ' ', 'g') || E'\t'
         || regexp_replace(lower(COALESCE(scope, '')), '\s+', ' ', 'g') || E'\t' || regexp_replace(lower(COALESCE(value, '')), '\s+', ' ', 'g')
$$;

CREATE FUNCTION hand_check_key(a TEXT, b TEXT) RETURNS TEXT
LANGUAGE SQL IMMUTABLE AS $$ SELECT LEAST(a, b) || E'\n' || GREATEST(a, b) $$;

-- Checks whose new key would be shared by two clashes that were checked differently cannot be rebuilt safely.
-- They are listed here and not carried over; a person has to look at them again.
CREATE TABLE hand_check_conflicts (
  id       SERIAL PRIMARY KEY,
  site_id  INTEGER NOT NULL,
  pair_key TEXT NOT NULL,
  note     TEXT NOT NULL
);

DELETE FROM hand_checks;

WITH checked AS (
  SELECT pr.site_id,
         hand_check_key(hand_check_side(pa.url, fa.quote, fa.attribute, fa.scope, fa.value_text),
                        hand_check_side(pb.url, fb.quote, fb.attribute, fb.scope, fb.value_text)) AS pair_key,
         CASE WHEN c.checked_not_clash THEN 'not_clash' ELSE 'confirm' END AS kind,
         c.check_note, COALESCE(c.hand_checked_at, NOW()) AS at
  FROM clashes c
  JOIN pairs pr ON pr.id = c.pair_id
  JOIN facts fa ON fa.id = pr.fact_a JOIN pages pa ON pa.id = fa.page_id
  JOIN facts fb ON fb.id = pr.fact_b JOIN pages pb ON pb.id = fb.page_id
  WHERE (c.hand_checked OR c.checked_not_clash) AND pr.site_id IS NOT NULL
), clashing AS (
  SELECT site_id, pair_key FROM checked GROUP BY site_id, pair_key HAVING count(DISTINCT kind) > 1
), flagged AS (
  INSERT INTO hand_check_conflicts (site_id, pair_key, note)
  SELECT site_id, pair_key, 'two clashes with the same facts were checked differently' FROM clashing
  RETURNING 1
)
INSERT INTO hand_checks (site_id, pair_key, kind, note, checked_at)
SELECT DISTINCT ON (site_id, pair_key) site_id, pair_key, kind, check_note, at FROM checked
WHERE (site_id, pair_key) NOT IN (SELECT site_id, pair_key FROM clashing)
ORDER BY site_id, pair_key, at;
