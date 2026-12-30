-- isolation: 20261230100100_entitlement.sql covers policy app.entitlement.operator_read; policy app.entitlement.operator_add; policy app.entitlement.operator_change -- the operator's command writes a licence as the owner, one tenant at a time
--
-- A licence is written by a command of the deployment (main.ts set-entitlement), as app_owner, which
-- FORCE holds to the policies like anybody. They open the rows of the one tenant of the transaction,
-- and only where it says that it is the operator's: a migration, or any other work of the owner, still
-- sees no row. No policy for DELETE: a row is never removed.
SET LOCAL lock_timeout = '5s';

CREATE POLICY operator_read ON app.entitlement FOR SELECT TO app_owner
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid)
    AND (SELECT current_setting('app.actor_id', true)) = 'system:operator');
CREATE POLICY operator_add ON app.entitlement FOR INSERT TO app_owner
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid)
    AND (SELECT current_setting('app.actor_id', true)) = 'system:operator');
CREATE POLICY operator_change ON app.entitlement FOR UPDATE TO app_owner
  USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid)
    AND (SELECT current_setting('app.actor_id', true)) = 'system:operator')
  WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid)
    AND (SELECT current_setting('app.actor_id', true)) = 'system:operator');
