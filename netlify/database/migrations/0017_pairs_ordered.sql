-- A pair is stored with its lower fact id first, so the same two facts are always one row. Rows written the other way round
-- (by an import that mapped ids) are put right first. When both orders exist, the one a person checked is kept, else the one
-- with a clash, else the one with more votes; whatever the other one held (its clash, its votes) is moved onto it. A pair that
-- swaps its two facts also swaps the side a fix rewords (clashes.fix_side) and the side a witness picked (witness.picked_side).
-- Safe to run again: once the constraint is there nothing is done.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pairs_ordered') THEN
    RETURN;
  END IF;

  DROP TABLE IF EXISTS pair_twins;
  CREATE TEMP TABLE pair_twins AS
  SELECT CASE WHEN sr > sf THEN r.id ELSE f.id END AS win, CASE WHEN sr > sf THEN f.id ELSE r.id END AS lose
  FROM (
    SELECT r.id AS rid, f.id AS fid,
           (SELECT COALESCE(max(CASE WHEN c.hand_checked OR c.checked_not_clash THEN 1000 ELSE 100 END), 0) FROM clashes c WHERE c.pair_id = r.id) + (SELECT count(*) FROM votes v WHERE v.pair_id = r.id) AS sr,
           (SELECT COALESCE(max(CASE WHEN c.hand_checked OR c.checked_not_clash THEN 1000 ELSE 100 END), 0) FROM clashes c WHERE c.pair_id = f.id) + (SELECT count(*) FROM votes v WHERE v.pair_id = f.id) AS sf
    FROM pairs r JOIN pairs f ON f.fact_a = r.fact_b AND f.fact_b = r.fact_a
    WHERE r.fact_a > r.fact_b
  ) x
  JOIN pairs r ON r.id = x.rid JOIN pairs f ON f.id = x.fid;

  -- the loser's clash moves to the survivor when the survivor has none; the two rows face opposite ways, so its side flips
  DROP TABLE IF EXISTS moved_clashes;
  CREATE TEMP TABLE moved_clashes AS
  SELECT c.id FROM clashes c JOIN pair_twins t ON c.pair_id = t.lose WHERE NOT EXISTS (SELECT 1 FROM clashes x WHERE x.pair_id = t.win);
  UPDATE witness w SET picked_side = CASE w.picked_side WHEN 'a' THEN 'b' WHEN 'b' THEN 'a' ELSE w.picked_side END
  WHERE w.clash_id IN (SELECT id FROM moved_clashes);
  UPDATE clashes c SET pair_id = t.win, fix_side = CASE c.fix_side WHEN 'a' THEN 'b' WHEN 'b' THEN 'a' END
  FROM pair_twins t WHERE c.pair_id = t.lose AND c.id IN (SELECT id FROM moved_clashes);
  DROP TABLE moved_clashes;
  UPDATE votes v SET pair_id = t.win FROM pair_twins t
  WHERE v.pair_id = t.lose AND NOT EXISTS (SELECT 1 FROM votes x WHERE x.pair_id = t.win AND x.model = v.model);
  DELETE FROM pairs WHERE id IN (SELECT lose FROM pair_twins);
  DROP TABLE pair_twins;

  -- what remains reversed is turned round, with the sides that name it
  UPDATE witness w SET picked_side = CASE w.picked_side WHEN 'a' THEN 'b' WHEN 'b' THEN 'a' ELSE w.picked_side END
  FROM clashes c JOIN pairs p ON p.id = c.pair_id WHERE w.clash_id = c.id AND p.fact_a > p.fact_b;
  UPDATE clashes c SET fix_side = CASE c.fix_side WHEN 'a' THEN 'b' WHEN 'b' THEN 'a' END
  FROM pairs p WHERE p.id = c.pair_id AND p.fact_a > p.fact_b;
  UPDATE pairs SET fact_a = fact_b, fact_b = fact_a WHERE fact_a > fact_b;

  ALTER TABLE pairs ADD CONSTRAINT pairs_ordered CHECK (fact_a < fact_b);
END $$;
