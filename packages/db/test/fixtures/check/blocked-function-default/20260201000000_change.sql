CREATE FUNCTION app.next_code() RETURNS text LANGUAGE sql RETURN 'n';
ALTER TABLE app.item ALTER COLUMN code SET DEFAULT app.next_code();
