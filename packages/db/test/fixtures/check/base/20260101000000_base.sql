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
CREATE VIEW report.item_label AS SELECT id, label FROM app.item;
GRANT SELECT ON report.item_label TO app_runtime;
