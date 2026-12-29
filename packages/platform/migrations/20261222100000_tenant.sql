-- The tenant root: the isolation boundary itself, so its own `id` is the isolation column.
CREATE TABLE app.tenant (
  id uuid NOT NULL,
  slug text NOT NULL,
  name text NOT NULL,
  locale text NOT NULL,
  base_currency text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_pkey PRIMARY KEY (id),
  -- Across all tenants on purpose: a slug is an address.
  CONSTRAINT tenant_slug_key UNIQUE (slug),
  CONSTRAINT tenant_slug_check
    CHECK (length(slug) <= 63 AND slug COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT tenant_name_check CHECK (name <> ''),
  CONSTRAINT tenant_locale_check CHECK (locale IN ('tr', 'en')),
  CONSTRAINT tenant_base_currency_check CHECK (base_currency COLLATE "C" ~ '^[A-Z]{3}$'),
  CONSTRAINT tenant_status_check CHECK (status IN ('active', 'suspended')),
  CONSTRAINT tenant_version_check CHECK (version > 0)
);
ALTER TABLE app.tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.tenant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.tenant FOR ALL TO app_runtime
  USING (id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));
-- A tenant may change how it looks, not what it is: a suspended one must not reactivate itself, and
-- deleting is an export and purge of its own. A service that changes more adds the column here.
REVOKE UPDATE, DELETE ON app.tenant FROM app_runtime;
GRANT UPDATE (name, locale, version, updated_at) ON app.tenant TO app_runtime;
