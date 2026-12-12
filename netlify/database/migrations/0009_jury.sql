-- Jury votes, verdicts and fix wording.
ALTER TABLE runs DROP CONSTRAINT runs_stage_check;
ALTER TABLE runs ADD CONSTRAINT runs_stage_check CHECK (stage IN ('crawl', 'extract', 'pair', 'landing', 'jury'));

ALTER TABLE votes ADD COLUMN same_scope BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE clashes
  ADD COLUMN agreeing        INTEGER,
  ADD COLUMN voted           INTEGER,
  ADD COLUMN fix_side        TEXT CHECK (fix_side IN ('a', 'b')),
  ADD COLUMN fix_tokens_in   INTEGER,
  ADD COLUMN fix_tokens_out  INTEGER;
