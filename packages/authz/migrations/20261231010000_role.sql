-- The roles of a tenant, what each may do, and who holds it (DOMAIN_MODEL §5, A2-02). Nothing here
-- decides an access: the policy engine reads these tables. Only packages/authz writes them.
-- Waiting for the referenced tables makes every later statement on them wait too.
SET LOCAL lock_timeout = '2s';

CREATE TABLE app.role (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  -- Which system preset of the code this role is; NULL for a role of the tenant's own.
  preset_key text,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  -- A role is archived, never deleted.
  status text NOT NULL DEFAULT 'active',
  is_active boolean GENERATED ALWAYS AS (status = 'active') STORED,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT role_pkey PRIMARY KEY (tenant_id, id),
  -- What an assignment refers to: only an active role is held by anyone.
  CONSTRAINT role_active_key UNIQUE (tenant_id, id, is_active),
  CONSTRAINT role_tenant_fkey FOREIGN KEY (tenant_id) REFERENCES app.tenant (id),
  CONSTRAINT role_preset_key_check CHECK (preset_key COLLATE "C" ~ '^[a-z][a-z0-9_]{0,62}$'),
  CONSTRAINT role_preset_active_check CHECK (preset_key IS NULL OR status = 'active'),
  -- As the name of a node of the organization tree (20261223100000_org_node.sql).
  CONSTRAINT role_name_check CHECK (
    char_length(name) BETWEEN 1 AND 200
    AND name IS NFC NORMALIZED
    AND name !~ '^[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]'
    AND name !~ '[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]$'
  ),
  CONSTRAINT role_description_check CHECK (char_length(description) <= 500),
  CONSTRAINT role_status_check CHECK (status IN ('active', 'archived')),
  CONSTRAINT role_version_check CHECK (version > 0)
);
-- One spelling among the active roles; case is the service's to compare, as in the tree.
CREATE UNIQUE INDEX role_active_name_key ON app.role (tenant_id, name) WHERE status = 'active';
CREATE UNIQUE INDEX role_preset_once_key ON app.role (tenant_id, preset_key)
  WHERE preset_key IS NOT NULL;
ALTER TABLE app.role ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.role FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.role FOR ALL TO app_runtime
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));
REVOKE ALL ON app.role FROM app_runtime;
GRANT SELECT, INSERT, UPDATE (name, description, status, version, updated_at)
  ON app.role TO app_runtime;

-- Allow only: there is no effect column and no deny. One row per role and permission, so a wider
-- scope replaces a narrower one.
CREATE TABLE app.role_grant (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  role_id uuid NOT NULL,
  permission_key text NOT NULL,
  scope text NOT NULL,
  CONSTRAINT role_grant_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT role_grant_once_key UNIQUE (tenant_id, role_id, permission_key),
  CONSTRAINT role_grant_role_fkey FOREIGN KEY (tenant_id, role_id)
    REFERENCES app.role (tenant_id, id),
  CONSTRAINT role_grant_permission_fkey FOREIGN KEY (permission_key)
    REFERENCES app.permission (key),
  CONSTRAINT role_grant_scope_check
    CHECK (scope IN ('own', 'team', 'department', 'organization'))
);
ALTER TABLE app.role_grant ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.role_grant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.role_grant FOR ALL TO app_runtime
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));
-- A grant is added or removed, never edited.
REVOKE ALL ON app.role_grant FROM app_runtime;
GRANT SELECT, INSERT, DELETE ON app.role_grant TO app_runtime;

-- What a foreign key cannot hold, held for every writer: a removed permission is not granted, and
-- a scope is one that the permission declares. An unknown key is left to the foreign key.
CREATE FUNCTION app.check_role_grant() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT FROM app.permission AS p
    WHERE p.key = NEW.permission_key
      AND (p.removed_at IS NOT NULL OR NOT NEW.scope = ANY (p.scopes))
  ) THEN
    RAISE EXCEPTION 'a grant needs a permission that is there, with a scope that it declares'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'role_grant_permission_check';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app.check_role_grant() FROM PUBLIC, app_runtime, app_auth;
-- Not for app_auth, which has nothing on this table and cannot read the catalogue: its statements
-- are refused by the privilege and by row-level security, and nothing here stands in front of them.
CREATE TRIGGER role_grant_permission BEFORE INSERT OR UPDATE ON app.role_grant
  FOR EACH ROW WHEN (current_user <> 'app_auth') EXECUTE FUNCTION app.check_role_grant();

-- A member holds a role for the whole tenant (no node) or for one subtree. It ends by removal; the
-- audit keeps the history. An archived node keeps its assignments, which give nothing.
CREATE TABLE app.role_assignment (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  membership_id uuid NOT NULL,
  role_id uuid NOT NULL,
  -- With the foreign key below: an archived role is held by nobody, and a held one stays active.
  role_must_be_active boolean GENERATED ALWAYS AS (true) STORED,
  org_node_id uuid,
  -- What the gate's opener set for the transaction, and so never the writer's word.
  assigned_by text NOT NULL DEFAULT nullif(current_setting('app.actor_id', true), ''),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT role_assignment_pkey PRIMARY KEY (tenant_id, id),
  -- "The whole tenant" counts as one value. Its first columns are what all grants of a member are
  -- read by.
  CONSTRAINT role_assignment_once_key
    UNIQUE NULLS NOT DISTINCT (tenant_id, membership_id, role_id, org_node_id),
  CONSTRAINT role_assignment_membership_fkey FOREIGN KEY (tenant_id, membership_id)
    REFERENCES app.membership (tenant_id, id),
  CONSTRAINT role_assignment_role_fkey FOREIGN KEY (tenant_id, role_id)
    REFERENCES app.role (tenant_id, id),
  CONSTRAINT role_assignment_active_role_fkey
    FOREIGN KEY (tenant_id, role_id, role_must_be_active)
    REFERENCES app.role (tenant_id, id, is_active),
  CONSTRAINT role_assignment_node_fkey FOREIGN KEY (tenant_id, org_node_id)
    REFERENCES app.org_node (tenant_id, id)
);
CREATE INDEX role_assignment_role_idx ON app.role_assignment (tenant_id, role_id);
ALTER TABLE app.role_assignment ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.role_assignment FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.role_assignment FOR ALL TO app_runtime
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));
-- An assignment is made and removed, never edited, so that assigned_by stays true. Whoever gives an
-- UPDATE on org_node_id brings with it a guard of the owner rule for a move (the triggers of
-- 20261231010100 see a removal alone) and a new assigned_by and assigned_at for the moved row.
REVOKE ALL ON app.role_assignment FROM app_runtime;
GRANT SELECT, INSERT (tenant_id, id, membership_id, role_id, org_node_id), DELETE
  ON app.role_assignment TO app_runtime;
