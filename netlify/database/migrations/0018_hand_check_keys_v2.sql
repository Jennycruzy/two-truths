-- Safe to run again: later keys are left alone.
-- A check belongs to what the page says, not to how a model worded it. Each side of a pair is now named by its page, its
-- quote (checked word for word by code) and where its number sits in that quote, plus the number itself, with spacing and
-- thousands commas written one way by code. No model-written attribute, scope or value wording is part of the key.
CREATE OR REPLACE FUNCTION hand_check_value_token(value TEXT) RETURNS TEXT
LANGUAGE SQL IMMUTABLE AS $$ SELECT (regexp_match(COALESCE(value, ''), '[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?'))[1] $$;

CREATE OR REPLACE FUNCTION hand_check_side2(url TEXT, quote TEXT, value TEXT) RETURNS TEXT
LANGUAGE SQL IMMUTABLE AS $$
  SELECT url || E'\t' || q.nq || E'\t'
         || (CASE WHEN q.tok IS NULL THEN 0
                  ELSE COALESCE(NULLIF(strpos(q.nq, q.tok), 0), NULLIF(strpos(q.nq, replace(q.tok, ',', '')), 0),
                           CASE WHEN q.tok !~ '[.]' THEN NULLIF(strpos(q.nq, to_char(replace(q.tok, ',', '')::numeric, 'FM999,999,999,999,999')), 0) END, 0) END)::text
         || E'\t' || COALESCE(replace(q.tok, ',', ''), regexp_replace(lower(COALESCE(value, '')), '\s+', ' ', 'g'))
  FROM (SELECT regexp_replace(lower(COALESCE(quote, '')), '\s+', ' ', 'g') AS nq, hand_check_value_token(value) AS tok) q
$$;

ALTER TABLE hand_check_conflicts ADD COLUMN IF NOT EXISTS kind TEXT;
ALTER TABLE hand_check_conflicts ADD COLUMN IF NOT EXISTS checked_at TIMESTAMPTZ;
ALTER TABLE hand_check_conflicts ADD COLUMN IF NOT EXISTS old_key TEXT;

-- The new key of every stored check, worked out from the parts the old key holds (page, quote, value), so a check whose
-- clash no longer exists is rebuilt too and can be put back when its pair is found again. Nothing is deleted.
DROP TABLE IF EXISTS hand_check_rekey;
CREATE TABLE hand_check_rekey AS
SELECT h.id, h.site_id, h.pair_key AS old_key, h.kind, h.note, h.checked_at,
       hand_check_key(
         hand_check_side2(split_part(split_part(h.pair_key, E'\n', 1), E'\t', 1), split_part(split_part(h.pair_key, E'\n', 1), E'\t', 2), split_part(split_part(h.pair_key, E'\n', 1), E'\t', 5)),
         hand_check_side2(split_part(split_part(h.pair_key, E'\n', 2), E'\t', 1), split_part(split_part(h.pair_key, E'\n', 2), E'\t', 2), split_part(split_part(h.pair_key, E'\n', 2), E'\t', 5))
       ) AS new_key
FROM hand_checks h
-- only keys in the earlier shape (page, quote, attribute, scope, value); a later key has "place:index" as its third part
WHERE h.pair_key !~ E'(^|\n)[^\t\n]*\t[^\t\n]*\t[0-9]+:[0-9]+\t' AND h.pair_key !~ '#set aside';

-- Checks that now share a key. Different verdicts: none of them is applied, all are listed. Same verdict: the earliest is kept.
INSERT INTO hand_check_conflicts (site_id, pair_key, note, kind, checked_at, old_key)
SELECT r.site_id, r.new_key,
       CASE WHEN g.kinds > 1 THEN 'checked differently for the same pair: ' || r.kind || ' ' || COALESCE(r.note, '')
            ELSE 'same verdict as an earlier check of this pair: ' || r.kind || ' ' || COALESCE(r.note, '') END,
       r.kind, r.checked_at, r.old_key
FROM hand_check_rekey r
JOIN (SELECT site_id, new_key, count(*) AS n, count(DISTINCT kind) AS kinds, min(id) AS first_id FROM hand_check_rekey GROUP BY site_id, new_key HAVING count(*) > 1) g
  ON g.site_id = r.site_id AND g.new_key = r.new_key
WHERE g.kinds > 1 OR r.id <> g.first_id;

UPDATE hand_checks h SET pair_key = r.new_key || E'\n#set aside ' || h.id
FROM hand_check_rekey r
JOIN (SELECT site_id, new_key, count(DISTINCT kind) AS kinds, min(id) AS first_id FROM hand_check_rekey GROUP BY site_id, new_key HAVING count(*) > 1) g
  ON g.site_id = r.site_id AND g.new_key = r.new_key
WHERE h.id = r.id AND (g.kinds > 1 OR r.id <> g.first_id);

UPDATE hand_checks h SET pair_key = r.new_key
FROM hand_check_rekey r
WHERE h.id = r.id AND h.pair_key = r.old_key;

DROP TABLE hand_check_rekey;
