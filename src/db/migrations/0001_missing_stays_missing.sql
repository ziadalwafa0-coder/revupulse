-- Missing facts become NULL instead of invented values. Safe to run more than once; deletes nothing.
-- Rows saved by the old extractor keep origin/data_version NULL, and the app stops showing them.
ALTER TABLE products ALTER COLUMN title DROP NOT NULL;
ALTER TABLE products ALTER COLUMN brand DROP NOT NULL;
ALTER TABLE products ALTER COLUMN image_url DROP NOT NULL;
ALTER TABLE products ALTER COLUMN price DROP NOT NULL;
ALTER TABLE products ALTER COLUMN average_rating DROP NOT NULL;
ALTER TABLE products ALTER COLUMN rating_breakdown DROP NOT NULL;
ALTER TABLE products ADD COLUMN IF NOT EXISTS data_version integer;

ALTER TABLE reviews ALTER COLUMN reviewer_name DROP NOT NULL;
ALTER TABLE reviews ALTER COLUMN rating DROP NOT NULL;
ALTER TABLE reviews ALTER COLUMN title DROP NOT NULL;
ALTER TABLE reviews ALTER COLUMN review_date DROP NOT NULL;
ALTER TABLE reviews ALTER COLUMN verified_purchase DROP NOT NULL;
ALTER TABLE reviews ALTER COLUMN verified_purchase DROP DEFAULT;
ALTER TABLE reviews ALTER COLUMN helpful_votes DROP NOT NULL;
ALTER TABLE reviews ALTER COLUMN helpful_votes DROP DEFAULT;
ALTER TABLE reviews ALTER COLUMN vine_voice DROP NOT NULL;
ALTER TABLE reviews ALTER COLUMN vine_voice DROP DEFAULT;
ALTER TABLE reviews ALTER COLUMN country DROP NOT NULL;
ALTER TABLE reviews ALTER COLUMN country DROP DEFAULT;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS reviewer_key text;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS reviewed_asin text;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS parent_asin text;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS source_hash text;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS source_url text;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS text_kind text;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS origin text;
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS topics jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE extraction_jobs ADD COLUMN IF NOT EXISTS notes jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE extraction_jobs ALTER COLUMN provider_used SET DEFAULT 'pending';
