-- Game plays, reader flags and the daily budget.

-- No personal data: a play stores only the card, the pick and whether it was right.
CREATE TABLE plays (
  id        SERIAL PRIMARY KEY,
  clash_id  INTEGER NOT NULL REFERENCES clashes(id) ON DELETE CASCADE,
  picked    TEXT NOT NULL,
  correct   BOOLEAN NOT NULL,
  at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX plays_clash_idx ON plays (clash_id);

CREATE TABLE flags (
  id        SERIAL PRIMARY KEY,
  clash_id  INTEGER NOT NULL REFERENCES clashes(id) ON DELETE CASCADE,
  note      TEXT,
  at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX flags_clash_idx ON flags (clash_id);

CREATE TABLE budget (
  day           DATE PRIMARY KEY,
  credits_used  DOUBLE PRECISION NOT NULL DEFAULT 0,
  cap           DOUBLE PRECISION NOT NULL
);
