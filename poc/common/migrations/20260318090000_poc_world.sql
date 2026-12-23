-- Throwaway schema of the proof of concept (docs/research/PROOF_OF_CONCEPT_PLAN.md §2). Applied to
-- scratch databases only, through `createScratchDatabase({ migrationRoots })`: `pnpm db:migrate`
-- looks in packages/ and modules/ and never finds it. Never copied into production code.
--
-- Every table follows the tenant table contract (packages/testing/src/leak-gate/README.md).
-- The bookkeeping defaults are the fixture instant, so that two seeded worlds are alike.
CREATE SCHEMA poc;
GRANT USAGE ON SCHEMA poc TO app_runtime;

CREATE TABLE poc.tenant (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  key text NOT NULL,
  slug text NOT NULL,
  name text NOT NULL,
  description text NOT NULL,
  locale text NOT NULL,
  base_currency text NOT NULL,
  status text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  CHECK (id = tenant_id)
);

CREATE TABLE poc.person (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  email text NOT NULL,
  display_name text NOT NULL,
  note text NOT NULL,
  status text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, email)
);

CREATE TABLE poc.org_node (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  type text NOT NULL,
  parent_id uuid,
  name text NOT NULL,
  description text NOT NULL,
  tax_number text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES poc.org_node (tenant_id, id)
);

CREATE TABLE poc.membership (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  user_id uuid NOT NULL,
  type text NOT NULL,
  home_node_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'inactive')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, user_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES poc.person (tenant_id, id),
  FOREIGN KEY (tenant_id, home_node_id) REFERENCES poc.org_node (tenant_id, id)
);

CREATE TABLE poc.role_profile (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  key text NOT NULL,
  name text NOT NULL,
  description text NOT NULL,
  grants jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key)
);

CREATE TABLE poc.role_assignment (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  membership_id uuid NOT NULL,
  role_id uuid NOT NULL,
  org_node_id uuid,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES poc.membership (tenant_id, id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES poc.role_profile (tenant_id, id),
  FOREIGN KEY (tenant_id, org_node_id) REFERENCES poc.org_node (tenant_id, id)
);

CREATE TABLE poc.service_identity (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  kind text NOT NULL,
  name text NOT NULL,
  description text NOT NULL,
  owner_membership_id uuid NOT NULL,
  status text NOT NULL,
  grants jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_membership_id) REFERENCES poc.membership (tenant_id, id)
);

CREATE TABLE poc.delegation (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  membership_id uuid NOT NULL,
  service_identity_id uuid NOT NULL,
  permission_subset jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES poc.membership (tenant_id, id),
  FOREIGN KEY (tenant_id, service_identity_id) REFERENCES poc.service_identity (tenant_id, id)
);

CREATE TABLE poc.account (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  owner_membership_id uuid NOT NULL,
  owning_node_id uuid NOT NULL,
  name text NOT NULL,
  tax_number text NOT NULL,
  status text NOT NULL,
  note text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_membership_id) REFERENCES poc.membership (tenant_id, id),
  FOREIGN KEY (tenant_id, owning_node_id) REFERENCES poc.org_node (tenant_id, id)
);

CREATE TABLE poc.relationship_type (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  key text NOT NULL,
  name text NOT NULL,
  inverse_name text NOT NULL,
  description text NOT NULL,
  hierarchical boolean NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key)
);

CREATE TABLE poc.account_relationship (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  from_account_id uuid NOT NULL,
  to_account_id uuid NOT NULL,
  type_id uuid NOT NULL,
  valid_from date NOT NULL,
  valid_to date,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, from_account_id) REFERENCES poc.account (tenant_id, id),
  FOREIGN KEY (tenant_id, to_account_id) REFERENCES poc.account (tenant_id, id),
  FOREIGN KEY (tenant_id, type_id) REFERENCES poc.relationship_type (tenant_id, id)
);

CREATE TABLE poc.contact (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  account_id uuid NOT NULL,
  name text NOT NULL,
  email text NOT NULL,
  phone text NOT NULL,
  note text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES poc.account (tenant_id, id)
);

CREATE TABLE poc.project (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  owner_membership_id uuid NOT NULL,
  owning_node_id uuid NOT NULL,
  account_id uuid,
  number text NOT NULL,
  name text NOT NULL,
  description text NOT NULL,
  status text NOT NULL CHECK (status IN ('draft', 'active', 'in_review', 'closed')),
  period_start date NOT NULL,
  period_end date NOT NULL,
  due_date date NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, owner_membership_id) REFERENCES poc.membership (tenant_id, id),
  FOREIGN KEY (tenant_id, owning_node_id) REFERENCES poc.org_node (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES poc.account (tenant_id, id)
);

CREATE TABLE poc.project_member (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  project_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  project_role text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, project_id, membership_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES poc.project (tenant_id, id),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES poc.membership (tenant_id, id)
);

CREATE TABLE poc.task (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  owner_membership_id uuid NOT NULL,
  owning_node_id uuid NOT NULL,
  project_id uuid,
  title text NOT NULL,
  description text NOT NULL,
  assignee_membership_id uuid,
  due_date date NOT NULL,
  status text NOT NULL CHECK (status IN ('todo', 'in_progress', 'done')),
  completed_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_membership_id) REFERENCES poc.membership (tenant_id, id),
  FOREIGN KEY (tenant_id, owning_node_id) REFERENCES poc.org_node (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES poc.project (tenant_id, id),
  FOREIGN KEY (tenant_id, assignee_membership_id) REFERENCES poc.membership (tenant_id, id)
);

CREATE TABLE poc.checklist (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  project_id uuid NOT NULL,
  title text NOT NULL,
  description text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES poc.project (tenant_id, id)
);

CREATE TABLE poc.checklist_item (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  checklist_id uuid NOT NULL,
  title text NOT NULL,
  note text NOT NULL,
  done_by_membership_id uuid,
  done_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, checklist_id) REFERENCES poc.checklist (tenant_id, id),
  FOREIGN KEY (tenant_id, done_by_membership_id) REFERENCES poc.membership (tenant_id, id)
);

CREATE TABLE poc.document_type (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  key text NOT NULL,
  name text NOT NULL,
  description text NOT NULL,
  schema_version integer NOT NULL,
  sensitivity text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key)
);

CREATE TABLE poc.document_request_list (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  account_id uuid,
  project_id uuid,
  title text NOT NULL,
  description text NOT NULL,
  template_version integer NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  CHECK (num_nonnulls(account_id, project_id) = 1),
  FOREIGN KEY (tenant_id, account_id) REFERENCES poc.account (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES poc.project (tenant_id, id)
);

CREATE TABLE poc.document_request (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  list_id uuid NOT NULL,
  document_type_id uuid NOT NULL,
  number text NOT NULL,
  title text NOT NULL,
  note text NOT NULL,
  state text NOT NULL CHECK (state IN ('requested', 'received', 'not_applicable')),
  due_date date NOT NULL,
  requested_from_contact_id uuid,
  not_applicable_reason text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK ((state = 'not_applicable') = (not_applicable_reason IS NOT NULL)),
  FOREIGN KEY (tenant_id, list_id) REFERENCES poc.document_request_list (tenant_id, id),
  FOREIGN KEY (tenant_id, document_type_id) REFERENCES poc.document_type (tenant_id, id),
  FOREIGN KEY (tenant_id, requested_from_contact_id) REFERENCES poc.contact (tenant_id, id)
);

CREATE TABLE poc.document (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  document_type_id uuid NOT NULL,
  account_id uuid,
  project_id uuid,
  request_id uuid,
  number text NOT NULL,
  title text NOT NULL,
  description text NOT NULL,
  owner_membership_id uuid NOT NULL,
  owning_node_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (num_nonnulls(account_id, project_id) > 0),
  FOREIGN KEY (tenant_id, document_type_id) REFERENCES poc.document_type (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES poc.account (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES poc.project (tenant_id, id),
  FOREIGN KEY (tenant_id, request_id) REFERENCES poc.document_request (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_membership_id) REFERENCES poc.membership (tenant_id, id),
  FOREIGN KEY (tenant_id, owning_node_id) REFERENCES poc.org_node (tenant_id, id)
);

CREATE TABLE poc.document_version (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  document_id uuid NOT NULL,
  version_no integer NOT NULL,
  file_name text NOT NULL,
  mime_type text NOT NULL,
  hash text NOT NULL,
  content_text text,
  content_base64 text,
  note text NOT NULL,
  uploaded_by_membership_id uuid NOT NULL,
  uploaded_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, document_id, version_no),
  CHECK (num_nonnulls(content_text, content_base64) = 1),
  FOREIGN KEY (tenant_id, document_id) REFERENCES poc.document (tenant_id, id),
  FOREIGN KEY (tenant_id, uploaded_by_membership_id) REFERENCES poc.membership (tenant_id, id)
);

CREATE TABLE poc.review (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  document_version_id uuid NOT NULL,
  reviewer_membership_id uuid NOT NULL,
  decision text CHECK (decision IN ('approved', 'rejected')),
  note text NOT NULL,
  decided_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  updated_at timestamptz NOT NULL DEFAULT '2026-03-18 09:00:00+00',
  PRIMARY KEY (tenant_id, id),
  CHECK ((decision IS NULL) = (decided_at IS NULL)),
  FOREIGN KEY (tenant_id, document_version_id) REFERENCES poc.document_version (tenant_id, id),
  FOREIGN KEY (tenant_id, reviewer_membership_id) REFERENCES poc.membership (tenant_id, id)
);

-- The same isolation and the same grants for every table above. No default privileges and no
-- grant on a later table: a new one must be added to this list.
DO $$
DECLARE
  name text;
  -- The canonical tenant expression, word for word.
  own text := $own$(tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))$own$;
BEGIN
  FOREACH name IN ARRAY ARRAY['tenant', 'person', 'org_node', 'membership', 'role_profile', 'role_assignment', 'service_identity', 'delegation', 'account', 'relationship_type', 'account_relationship', 'contact', 'project', 'project_member', 'task', 'checklist', 'checklist_item', 'document_type', 'document_request_list', 'document_request', 'document', 'document_version', 'review']
  LOOP
    EXECUTE format('ALTER TABLE poc.%I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('ALTER TABLE poc.%I FORCE ROW LEVEL SECURITY', name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON poc.%I FOR ALL TO app_runtime USING %s WITH CHECK %s',
      name, own, own);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON poc.%I TO app_runtime', name);
  END LOOP;
END
$$;
