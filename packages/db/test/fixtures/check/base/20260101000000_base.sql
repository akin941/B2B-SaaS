CREATE TABLE app.category (id int PRIMARY KEY);

CREATE TYPE app.item_kind AS ENUM ('draft', 'final');
CREATE DOMAIN app.short_text AS text;

CREATE FUNCTION app.item_code(int) RETURNS text LANGUAGE sql IMMUTABLE RETURN 'item-' || $1;
GRANT EXECUTE ON FUNCTION app.item_code(int) TO app_runtime;

CREATE TABLE app.item (
  id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL,
  label text NOT NULL,
  note text,
  code text NOT NULL DEFAULT 'none',
  title app.short_text,
  kind app.item_kind NOT NULL DEFAULT 'draft'
);
CREATE UNIQUE INDEX item_code_once ON app.item (tenant_id, code, id);
ALTER TABLE app.item ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.item FORCE ROW LEVEL SECURITY;
CREATE POLICY item_all ON app.item USING (true) WITH CHECK (true);

CREATE SCHEMA report;
GRANT USAGE ON SCHEMA report TO app_runtime;
CREATE VIEW report.item_label WITH (security_invoker = true) AS SELECT id, label FROM app.item;
GRANT SELECT ON report.item_label TO app_runtime;

CREATE TYPE app.unused_kind AS ENUM ('x');

CREATE FUNCTION app.greet(times int DEFAULT 1) RETURNS text LANGUAGE sql RETURN repeat('a', times);
GRANT EXECUTE ON FUNCTION app.greet(int) TO app_runtime;

-- One function each for a policy, a default and a CHECK.
CREATE FUNCTION app.current_tenant() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT current_setting('app.tenant_id', true)::uuid $$;
CREATE FUNCTION app.default_flag() RETURNS text LANGUAGE sql AS $$ SELECT 'on' $$;
CREATE FUNCTION app.flag_ok(text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT $1 <> '' $$;
GRANT EXECUTE ON FUNCTION app.current_tenant(), app.default_flag(), app.flag_ok(text) TO app_runtime;

CREATE TABLE app.slot (
  id int CONSTRAINT slot_pkey PRIMARY KEY,
  code int CONSTRAINT slot_code_key UNIQUE,
  span int,
  flag text DEFAULT app.default_flag() CONSTRAINT slot_flag_ok CHECK (app.flag_ok(flag)),
  CONSTRAINT slot_span_excl EXCLUDE USING btree (span WITH =)
);
ALTER TABLE app.slot ENABLE ROW LEVEL SECURITY;
CREATE POLICY slot_all ON app.slot USING (app.current_tenant() IS NOT NULL);

CREATE FUNCTION app.touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
CREATE TRIGGER item_touch BEFORE UPDATE ON app.item FOR EACH ROW EXECUTE FUNCTION app.touch();
CREATE RULE item_keep AS ON UPDATE TO app.item WHERE false DO INSTEAD NOTHING;
