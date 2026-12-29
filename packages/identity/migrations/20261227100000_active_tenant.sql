-- The one tenant a session works in (DOMAIN_MODEL §5). A row says what was chosen, never that it is
-- allowed: every request reads it together with the membership, the tenant and the person.
CREATE TABLE app.active_tenant (
  -- Names the session, and opens none: the library's row id, not the token its cookie carries.
  session_ref text NOT NULL,
  user_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  selected_at timestamptz NOT NULL DEFAULT now(),
  -- When the session is over at the latest: a row past it is only waiting to be removed.
  expires_at timestamptz NOT NULL,
  CONSTRAINT active_tenant_pkey PRIMARY KEY (session_ref),
  CONSTRAINT active_tenant_session_ref_check CHECK (session_ref <> ''),
  CONSTRAINT active_tenant_membership_fkey FOREIGN KEY (tenant_id, membership_id)
    REFERENCES app.membership (tenant_id, id)
);
-- The rows of one person, to remove the ones that are over.
CREATE INDEX active_tenant_user_idx ON app.active_tenant (user_id);
ALTER TABLE app.active_tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.active_tenant FORCE ROW LEVEL SECURITY;
-- It belongs to a person, not to a tenant: a tenant's own transaction has nothing to do here.
CREATE POLICY own_active_tenant ON app.active_tenant FOR ALL TO app_auth
  USING (user_id = (SELECT nullif(current_setting('app.user_id', true), '')::uuid))
  WITH CHECK (user_id = (SELECT nullif(current_setting('app.user_id', true), '')::uuid));
REVOKE ALL ON app.active_tenant FROM app_runtime, app_auth;
-- Which session and whose it is never changes.
GRANT SELECT (session_ref, user_id, tenant_id, membership_id, expires_at),
      INSERT (session_ref, user_id, tenant_id, membership_id, expires_at),
      UPDATE (tenant_id, membership_id, selected_at),
      DELETE
  ON app.active_tenant TO app_auth;
