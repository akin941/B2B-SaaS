-- One organization tree per tenant: legal entity, branch, department, team. A tenant may have
-- several legal entities, each the root of its own subtree. A level may be skipped.
-- The parent's type is part of the foreign key, so a wrong order cannot be stored; and because the
-- rank must strictly increase along every edge, a cycle is impossible. No trigger, and no race
-- between two concurrent moves.
CREATE TABLE app.org_node (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  type text NOT NULL,
  name text NOT NULL,
  -- A node is archived, never deleted.
  status text NOT NULL DEFAULT 'active',
  parent_id uuid,
  parent_type text,
  tax_number text,
  country text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT org_node_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT org_node_type_key UNIQUE (tenant_id, id, type),
  -- Two siblings of one name could not be told apart where a scope is chosen.
  CONSTRAINT org_node_sibling_name_key UNIQUE NULLS NOT DISTINCT (tenant_id, parent_id, name),
  CONSTRAINT org_node_tenant_fkey FOREIGN KEY (tenant_id) REFERENCES app.tenant (id),
  CONSTRAINT org_node_parent_fkey FOREIGN KEY (tenant_id, parent_id, parent_type)
    REFERENCES app.org_node (tenant_id, id, type),
  CONSTRAINT org_node_type_check CHECK (type IN ('legal_entity', 'branch', 'department', 'team')),
  -- Both or neither: a foreign key with one column NULL is not checked at all.
  CONSTRAINT org_node_parent_pair_check CHECK ((parent_id IS NULL) = (parent_type IS NULL)),
  CONSTRAINT org_node_root_check CHECK ((type = 'legal_entity') = (parent_id IS NULL)),
  -- A CASE yields NULL for a word it does not know, and a CHECK accepts NULL: hence coalesce.
  CONSTRAINT org_node_rank_check CHECK (
    parent_type IS NULL OR coalesce(
      CASE parent_type
        WHEN 'legal_entity' THEN 0 WHEN 'branch' THEN 1 WHEN 'department' THEN 2 WHEN 'team' THEN 3
      END < CASE type
        WHEN 'legal_entity' THEN 0 WHEN 'branch' THEN 1 WHEN 'department' THEN 2 WHEN 'team' THEN 3
      END,
      false
    )
  ),
  CONSTRAINT org_node_legal_entity_check
    CHECK (type = 'legal_entity' OR (tax_number IS NULL AND country IS NULL)),
  -- One spelling of a name as far as its form goes: 1 to 200 characters, composed (NFC), and no
  -- white space (Unicode White_Space) at either end. Case and invisible characters are not ruled on.
  CONSTRAINT org_node_name_check CHECK (
    char_length(name) BETWEEN 1 AND 200
    AND name IS NFC NORMALIZED
    AND name !~ '^[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]'
    AND name !~ '[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]$'
  ),
  CONSTRAINT org_node_status_check CHECK (status IN ('active', 'archived')),
  CONSTRAINT org_node_version_check CHECK (version > 0)
);
ALTER TABLE app.org_node ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.org_node FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.org_node FOR ALL TO app_runtime
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));
-- Stated, not inherited. Moving a node (parent_id, parent_type) and changing its type come with the
-- task that changes the tree; app_auth has nothing here.
REVOKE ALL ON app.org_node FROM app_runtime;
GRANT SELECT, INSERT, UPDATE (name, status, version, updated_at) ON app.org_node TO app_runtime;
