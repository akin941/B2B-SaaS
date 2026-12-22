CREATE OR REPLACE FUNCTION app.default_flag() RETURNS text LANGUAGE sql AS $$ SELECT 'off' $$;
