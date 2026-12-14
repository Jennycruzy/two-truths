-- A pull request that was closed without a merge but carries a notice that it was taken in elsewhere (moved into a private repository with its
-- authorship kept) is not a rejection. The tracker stores the link to that notice.
ALTER TABLE fixes ADD COLUMN IF NOT EXISTS notice_url TEXT;
