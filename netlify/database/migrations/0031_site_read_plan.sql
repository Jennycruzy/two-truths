-- How a census edition chose its pages when the site is too big to read in full, in plain words (for example "pricing, limits and
-- quotas pages"). Empty for a site read in full and for a visitor's live check.
ALTER TABLE sites ADD COLUMN IF NOT EXISTS read_plan TEXT;
