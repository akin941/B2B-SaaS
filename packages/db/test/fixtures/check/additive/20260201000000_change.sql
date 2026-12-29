CREATE TABLE app.entry (
  id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL,
  item_id int NOT NULL REFERENCES app.item,
  body text NOT NULL CHECK (length(body) > 0),
  UNIQUE (tenant_id, item_id, id)
);
ALTER TABLE app.entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.entry FORCE ROW LEVEL SECURITY;
CREATE POLICY entry_all ON app.entry USING (true) WITH CHECK (true);

ALTER TABLE app.item ADD COLUMN category_id int REFERENCES app.category;
ALTER TABLE app.item ADD COLUMN reference text CONSTRAINT item_reference_key UNIQUE;
ALTER TABLE app.item ADD COLUMN rank int CHECK (rank > 0);
ALTER TABLE app.item ADD COLUMN state text NOT NULL DEFAULT 'open';
CREATE INDEX item_label_idx ON app.item (label);
ALTER TYPE app.item_kind ADD VALUE 'archived';

CREATE FUNCTION app.entry_key(int) RETURNS text LANGUAGE sql IMMUTABLE RETURN 'entry-' || $1;
GRANT EXECUTE ON FUNCTION app.entry_key(int) TO app_runtime;
