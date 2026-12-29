ALTER TABLE app.item ADD COLUMN extra int;
ALTER TABLE app.item ADD CONSTRAINT item_extra_set CHECK (extra IS NOT NULL) NOT VALID;
