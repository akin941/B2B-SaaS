-- contract: 20261230100100_entitlement.sql covers table app.entitlement; column app.entitlement.tenant_id; column app.entitlement.id; column app.entitlement.module_key; column app.entitlement.module_kind; column app.entitlement.valid_from; column app.entitlement.valid_to; column app.entitlement.limits; column app.entitlement.version; column app.entitlement.created_at; column app.entitlement.updated_at -- the application cannot license itself; the previous version has the write and nothing that calls it
--
-- A licence is read by the application and written by the operator alone (the two files before this
-- one). The column grant of UPDATE goes with the table's.
REVOKE INSERT, UPDATE ON app.entitlement FROM app_runtime;
