-- One function behind the append-only triggers of both audit tables. It runs with the caller's
-- rights, resolves no name and can be executed by nobody but its owner; a trigger fires all the
-- same.
CREATE FUNCTION app.refuse_audit_change() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'audit records are append-only' USING ERRCODE = 'object_not_in_prerequisite_state';
END
$$;
REVOKE ALL ON FUNCTION app.refuse_audit_change() FROM PUBLIC, app_runtime, app_auth;

-- What happened in a tenant: who did what to which record, and how it ended. Ids, codes and field
-- values; never the content of a document, a note, a prompt or an answer.
CREATE TABLE app.audit_event (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_type text NOT NULL,
  -- The person, the service identity or the name of our own job.
  actor_id text NOT NULL,
  on_behalf_of uuid,
  action_key text NOT NULL,
  action_version integer NOT NULL,
  resource_type text NOT NULL,
  resource_id uuid,
  outcome text NOT NULL,
  reason text,
  field_changes jsonb NOT NULL DEFAULT '[]',
  content_refs jsonb NOT NULL DEFAULT '[]',
  request_id uuid NOT NULL,
  idempotency_key text,
  CONSTRAINT audit_event_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT audit_event_tenant_fkey FOREIGN KEY (tenant_id) REFERENCES app.tenant (id),
  CONSTRAINT audit_event_actor_type_check
    CHECK (actor_type IN ('human', 'agent', 'system', 'support')),
  CONSTRAINT audit_event_actor_id_check CHECK (actor_id <> ''),
  CONSTRAINT audit_event_action_key_check CHECK (action_key <> ''),
  CONSTRAINT audit_event_action_version_check CHECK (action_version > 0),
  CONSTRAINT audit_event_resource_type_check CHECK (resource_type <> ''),
  CONSTRAINT audit_event_outcome_check CHECK (outcome IN ('succeeded', 'denied', 'failed')),
  CONSTRAINT audit_event_field_changes_check CHECK (jsonb_typeof(field_changes) = 'array'),
  CONSTRAINT audit_event_content_refs_check CHECK (jsonb_typeof(content_refs) = 'array')
);
CREATE INDEX audit_event_time_idx ON app.audit_event (tenant_id, occurred_at DESC, id);
CREATE INDEX audit_event_resource_idx ON app.audit_event (tenant_id, resource_type, resource_id);
ALTER TABLE app.audit_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.audit_event FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.audit_event FOR ALL TO app_runtime
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));
-- Stated, not inherited: events are added and read, never changed or removed. app_auth has nothing.
-- INSERT column by column, without occurred_at: the time of an event is the database's.
REVOKE ALL ON app.audit_event FROM app_runtime, app_auth;
GRANT SELECT,
      INSERT (tenant_id, id, actor_type, actor_id, on_behalf_of, action_key, action_version,
              resource_type, resource_id, outcome, reason, field_changes, content_refs, request_id,
              idempotency_key)
  ON app.audit_event TO app_runtime;
-- Append-only for every role, the owner included: privileges alone do not hold the owner.
CREATE TRIGGER audit_event_append_only BEFORE UPDATE OR DELETE ON app.audit_event
  FOR EACH ROW EXECUTE FUNCTION app.refuse_audit_change();
CREATE TRIGGER audit_event_no_truncate BEFORE TRUNCATE ON app.audit_event
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_audit_change();
