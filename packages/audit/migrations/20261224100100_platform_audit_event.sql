-- Events that belong to no tenant: signing in and out, ending a session, disabling a person,
-- provisioning a tenant. No address, name or e-mail is kept, not even hashed.
CREATE TABLE app.platform_audit_event (
  id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  event_key text NOT NULL,
  user_id uuid,
  outcome text NOT NULL,
  reason_code text,
  request_id uuid NOT NULL,
  -- The network of the caller, never the address: a full one cannot be stored.
  client_ip_prefix cidr,
  CONSTRAINT platform_audit_event_pkey PRIMARY KEY (id),
  CONSTRAINT platform_audit_event_event_key_check CHECK (event_key ~ '^[a-z][a-z_.]{0,62}$'),
  CONSTRAINT platform_audit_event_outcome_check
    CHECK (outcome IN ('requested', 'succeeded', 'failed', 'denied')),
  CONSTRAINT platform_audit_event_reason_code_check CHECK (reason_code ~ '^[a-z][a-z_]{0,62}$'),
  CONSTRAINT platform_audit_event_client_ip_prefix_check CHECK (
    masklen(client_ip_prefix) = CASE family(client_ip_prefix) WHEN 4 THEN 24 ELSE 48 END
  )
);
ALTER TABLE app.platform_audit_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.platform_audit_event FORCE ROW LEVEL SECURITY;
-- The pre-login role adds events and reads none, not even its own. app_runtime has nothing here.
CREATE POLICY append ON app.platform_audit_event FOR INSERT TO app_auth WITH CHECK (true);
REVOKE ALL ON app.platform_audit_event FROM app_runtime, app_auth;
GRANT INSERT (id, event_key, user_id, outcome, reason_code, request_id, client_ip_prefix)
  ON app.platform_audit_event TO app_auth;
CREATE TRIGGER platform_audit_event_append_only BEFORE UPDATE OR DELETE ON app.platform_audit_event
  FOR EACH ROW EXECUTE FUNCTION app.refuse_audit_change();
CREATE TRIGGER platform_audit_event_no_truncate BEFORE TRUNCATE ON app.platform_audit_event
  FOR EACH STATEMENT EXECUTE FUNCTION app.refuse_audit_change();
