-- A fact is identified by who produced it as well as by what it says. Without the model in the key,
-- a fact read by code from a page (the landing card) hid the same fact read by a model.
DROP INDEX facts_identity_idx;
CREATE UNIQUE INDEX facts_identity_idx ON facts (page_sha, model, quote, attribute, COALESCE(scope, ''), COALESCE(value_text, ''));
