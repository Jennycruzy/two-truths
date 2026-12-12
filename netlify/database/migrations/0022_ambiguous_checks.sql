-- A fact that two or more places in its quote fit equally (occ -1) cannot be told from its neighbour by position, so its key
-- also carries the attribute and scope wording: a check on it covers that one card only. Every other fact keeps the key it had.
CREATE OR REPLACE FUNCTION hand_check_side4(url TEXT, quote TEXT, value TEXT, pos INTEGER, occ INTEGER, unit_norm TEXT, attribute TEXT, scope TEXT) RETURNS TEXT
LANGUAGE SQL IMMUTABLE AS $$
  SELECT hand_check_side3(url, quote, value, pos, occ, unit_norm)
         || CASE WHEN COALESCE(occ, 0) < 0
                 THEN E'\t' || regexp_replace(lower(COALESCE(attribute, '')), '\s+', ' ', 'g') || '|' || regexp_replace(lower(COALESCE(scope, '')), '\s+', ' ', 'g')
                 ELSE '' END
$$;
