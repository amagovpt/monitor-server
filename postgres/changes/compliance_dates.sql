-- The date of a stamp or declaration gets its own column, apart from the audit columns.
-- Existing rows take updated_at, which is the date published until now.
ALTER TABLE website_stamps ADD COLUMN IF NOT EXISTS stamp_date timestamptz;
UPDATE website_stamps SET stamp_date = updated_at WHERE stamp_date IS NULL;
ALTER TABLE website_stamps ALTER COLUMN stamp_date SET NOT NULL;
ALTER TABLE website_declarations ADD COLUMN IF NOT EXISTS declaration_date timestamptz;
UPDATE website_declarations SET declaration_date = updated_at WHERE declaration_date IS NULL;
ALTER TABLE website_declarations ALTER COLUMN declaration_date SET NOT NULL;
