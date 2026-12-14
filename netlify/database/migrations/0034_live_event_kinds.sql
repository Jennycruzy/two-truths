-- A live check also streams the page it read and the pair the jury decided.
ALTER TABLE live_events DROP CONSTRAINT IF EXISTS live_events_kind_check;
ALTER TABLE live_events ADD CONSTRAINT live_events_kind_check CHECK (kind IN ('stage', 'gateway', 'note', 'page', 'pair'));
