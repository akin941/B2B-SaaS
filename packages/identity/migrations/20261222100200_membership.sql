-- Which person belongs to which tenant.
CREATE TABLE app.membership (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  user_id uuid NOT NULL,
  -- Nothing creates 'external' yet; until then it means no access.
  type text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT membership_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT membership_user_key UNIQUE (tenant_id, user_id),
  CONSTRAINT membership_tenant_fkey FOREIGN KEY (tenant_id) REFERENCES app.tenant (id),
  CONSTRAINT membership_user_fkey FOREIGN KEY (user_id) REFERENCES app.app_user (id),
  CONSTRAINT membership_type_check CHECK (type IN ('internal', 'external')),
  CONSTRAINT membership_status_check CHECK (status IN ('active', 'inactive')),
  CONSTRAINT membership_version_check CHECK (version > 0)
);
-- For app_auth, which looks for the memberships of one person in every tenant.
CREATE INDEX membership_user_idx ON app.membership (user_id);
ALTER TABLE app.membership ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.membership FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.membership FOR ALL TO app_runtime
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));
-- Whose membership it is never changes, and one ends by its status, so that it leaves a trace.
REVOKE UPDATE, DELETE ON app.membership FROM app_runtime;
GRANT UPDATE (status, version, updated_at) ON app.membership TO app_runtime;

-- Before a tenant is chosen: the memberships of the one person this transaction was opened for.
CREATE POLICY own_memberships ON app.membership FOR SELECT TO app_auth
  USING (user_id = (SELECT nullif(current_setting('app.user_id', true), '')::uuid));
GRANT SELECT ON app.membership TO app_auth;

-- Neither of these names a tenant or a person: the policy of app.membership for the same role
-- decides which memberships the subquery finds, and with that which rows these show.
CREATE POLICY own_tenants ON app.tenant FOR SELECT TO app_auth
  USING (EXISTS (SELECT FROM app.membership AS m WHERE m.tenant_id = tenant.id));
GRANT SELECT (id, slug, name, locale, status) ON app.tenant TO app_auth;

CREATE POLICY tenant_members ON app.app_user FOR SELECT TO app_runtime
  USING (EXISTS (SELECT FROM app.membership AS m WHERE m.user_id = app_user.id));
