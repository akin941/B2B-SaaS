-- contract: 20261230100000_module.sql covers constraint app.module.module_kind_check -- one more key is core; no row of the previous version has that key
-- `authz` is a core module (packages/authz, CORE_MODULES): a tenant needs no licence to manage who
-- may do what, and cannot switch it off.
SET LOCAL lock_timeout = '2s';
ALTER TABLE app.module DROP CONSTRAINT module_kind_check;
ALTER TABLE app.module ADD CONSTRAINT module_kind_check CHECK (
  kind = CASE WHEN key IN ('platform', 'organization', 'identity', 'audit', 'authz')
              THEN 'core' ELSE 'optional' END
);
