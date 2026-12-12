-- A pair is stored with its lower fact id first, so the same two facts are always one row. Rows written the other way round
-- (by an import that mapped ids) are put right first; when both orders exist the one that has a clash is kept.
DELETE FROM pairs q
WHERE q.fact_a < q.fact_b
  AND EXISTS (SELECT 1 FROM pairs p WHERE p.fact_a = q.fact_b AND p.fact_b = q.fact_a AND EXISTS (SELECT 1 FROM clashes c WHERE c.pair_id = p.id))
  AND NOT EXISTS (SELECT 1 FROM clashes c WHERE c.pair_id = q.id);

DELETE FROM pairs p
WHERE p.fact_a > p.fact_b
  AND EXISTS (SELECT 1 FROM pairs q WHERE q.fact_a = p.fact_b AND q.fact_b = p.fact_a);

UPDATE pairs SET fact_a = fact_b, fact_b = fact_a WHERE fact_a > fact_b;

ALTER TABLE pairs ADD CONSTRAINT pairs_ordered CHECK (fact_a < fact_b);
