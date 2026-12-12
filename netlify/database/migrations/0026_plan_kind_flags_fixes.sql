-- The ruling a planned duplicate removal was made for, so a check ruled again in the meantime is never removed.
ALTER TABLE hand_check_plan ADD COLUMN IF NOT EXISTS kind TEXT;
