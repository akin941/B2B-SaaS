-- isolation: 20261224100000_audit_event.sql covers policy app.audit_event.operator_record; policy app.audit_event.operator_name_reserved -- the operator's command records its change in the tenant's trail, in the same transaction, in a name that the application cannot take
--
-- The owner adds the operator's events of the one tenant of its transaction, in the operator's name
-- alone, and reads none. app_owner is under FORCE, so without this it could write no event.
SET LOCAL lock_timeout = '5s';

CREATE POLICY operator_record ON app.audit_event FOR INSERT TO app_owner
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid)
    AND actor_type = 'system' AND actor_id = 'system:operator');

-- The name is the operator's alone: an event of the application cannot read as one of them. Of the
-- application roles only app_runtime adds events. A missing actor stays for NOT NULL to refuse.
CREATE POLICY operator_name_reserved ON app.audit_event AS RESTRICTIVE FOR INSERT TO app_runtime
  WITH CHECK (actor_id IS DISTINCT FROM 'system:operator');
