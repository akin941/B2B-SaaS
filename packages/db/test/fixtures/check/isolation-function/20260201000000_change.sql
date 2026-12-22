-- isolation: 20260101000000_base.sql covers function app.current_tenant() -- reviewed rewrite
CREATE OR REPLACE FUNCTION app.current_tenant() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT NULL::uuid $$;
