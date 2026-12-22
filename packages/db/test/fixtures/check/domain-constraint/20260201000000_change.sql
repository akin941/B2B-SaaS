ALTER DOMAIN app.short_text ADD CONSTRAINT short_enough CHECK (length(VALUE) < 9);
