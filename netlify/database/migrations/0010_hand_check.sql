-- A person checks a red card by hand. The engine never sets these columns on its own.
ALTER TABLE clashes
  ADD COLUMN hand_checked_at    TIMESTAMPTZ,
  ADD COLUMN checked_not_clash  BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN check_note         TEXT,
  ADD COLUMN grey_note          TEXT,
  ADD COLUMN escalated          BOOLEAN NOT NULL DEFAULT FALSE;
