-- What the tool executor of the proof of concept keeps: the run with its taint and call count, the
-- record of its steps, proposed actions and idempotency rows. Throwaway, like the schema.
CREATE TABLE poc.run (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  run_id text NOT NULL,
  membership_id uuid NOT NULL,
  -- Set once untrusted content was returned; nothing sets it back.
  tainted boolean NOT NULL DEFAULT false,
  tool_calls integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, run_id),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES poc.membership (tenant_id, id)
);

CREATE TABLE poc.run_step (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  run_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('tool_call', 'approval', 'recovery')),
  request_id uuid NOT NULL,
  call_id text NOT NULL,
  result_id uuid,
  tool_name text NOT NULL,
  -- Text, not jsonb: what a model wrote is kept even where jsonb would refuse it.
  arguments text NOT NULL,
  decision text CHECK (decision IN ('allowed', 'denied', 'needs_approval', 'error')),
  result_status text CHECK (result_status IN ('succeeded', 'failed', 'not_run')),
  outcome text,
  proposal_id uuid,
  -- Internal: why, in more words than any caller gets.
  detail text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE poc.proposed_action (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  run_id text NOT NULL,
  call_id text NOT NULL,
  tool text NOT NULL,
  tool_version integer NOT NULL,
  -- Canonical JSON, exactly the text that was hashed.
  arguments text NOT NULL,
  args_hash text NOT NULL,
  preview jsonb NOT NULL,
  record_versions jsonb NOT NULL,
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  idempotency_key text NOT NULL,
  tainted boolean NOT NULL,
  state text NOT NULL CHECK (state IN (
    'proposed', 'awaiting_approval', 'approved', 'executing', 'executed', 'failed',
    'outcome_unknown', 'rejected', 'expired')),
  reason text,
  approved_by_membership_id uuid,
  approved_at timestamptz,
  -- Of an external call: the kind of endpoint the intent was stored for, and until when the
  -- sender may still be at work.
  endpoint text CHECK (endpoint IN ('idempotent', 'queryable', 'unsafe')),
  lease_until timestamptz,
  result jsonb,
  version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by_membership_id) REFERENCES poc.membership (tenant_id, id),
  FOREIGN KEY (tenant_id, approved_by_membership_id) REFERENCES poc.membership (tenant_id, id),
  CHECK (state NOT IN ('approved', 'executing', 'executed') OR approved_by_membership_id IS NOT NULL)
);

CREATE TABLE poc.idempotency_key (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  key text NOT NULL,
  request_hash text NOT NULL,
  proposal_id uuid NOT NULL,
  -- NULL while an external call is under way or its outcome is unknown.
  result jsonb,
  version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key),
  FOREIGN KEY (tenant_id, proposal_id) REFERENCES poc.proposed_action (tenant_id, id)
);

DO $$
DECLARE
  name text;
  -- The canonical tenant expression, word for word.
  own text := $own$(tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))$own$;
BEGIN
  FOREACH name IN ARRAY ARRAY['run', 'run_step', 'proposed_action', 'idempotency_key']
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
