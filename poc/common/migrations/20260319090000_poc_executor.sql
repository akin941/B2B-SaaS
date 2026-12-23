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
  -- The number of the tool call in its run, from `run.tool_calls`; NULL for a decision, a
  -- recovery, and a call that does not count in the run.
  seq integer,
  kind text NOT NULL CHECK (kind IN ('tool_call', 'approval', 'recovery')),
  request_id uuid NOT NULL,
  call_id text NOT NULL,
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
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, run_id, seq)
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
  -- Of an external call: the kind of endpoint the intent was stored for, who may send and write
  -- its result (a new token for every claim), until when that sender may still be at work, and how
  -- many sends were ever permitted.
  endpoint text CHECK (endpoint IN ('idempotent', 'queryable', 'unsafe')),
  lease_token uuid,
  lease_until timestamptz,
  sends integer NOT NULL DEFAULT 0,
  -- Executions of an internal write that failed for a passing reason.
  attempts integer NOT NULL DEFAULT 0,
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
  -- Nothing happened under this key: it may be claimed again. No row is ever deleted.
  released boolean NOT NULL DEFAULT false,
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
    EXECUTE format('GRANT SELECT, INSERT ON poc.%I TO app_runtime', name);
  END LOOP;
END
$$;

-- Nothing is deleted, and only what moves on is updated.
GRANT UPDATE (tool_calls, tainted, version) ON poc.run TO app_runtime;
GRANT UPDATE (decision, result_status, outcome, proposal_id, detail, version)
  ON poc.run_step TO app_runtime;
GRANT UPDATE ON poc.proposed_action, poc.idempotency_key TO app_runtime;

-- A taint stays, and a step that has its decision is written no more.
CREATE FUNCTION poc.keep_taint() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF OLD.tainted AND NOT NEW.tainted THEN
    RAISE EXCEPTION 'a taint is not taken back' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION poc.keep_finished_step() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF OLD.decision IS NOT NULL OR OLD.outcome IS NOT NULL THEN
    RAISE EXCEPTION 'a finished step is not changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION poc.keep_taint(), poc.keep_finished_step() FROM PUBLIC;

CREATE TRIGGER keep_taint BEFORE UPDATE ON poc.run
  FOR EACH ROW EXECUTE FUNCTION poc.keep_taint();
CREATE TRIGGER keep_finished_step BEFORE UPDATE ON poc.run_step
  FOR EACH ROW EXECUTE FUNCTION poc.keep_finished_step();
