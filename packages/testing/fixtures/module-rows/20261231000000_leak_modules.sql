-- Rows of the two global catalogue tables for the leak gate, which the application cannot write.
-- Many optional modules: a tenant takes each at most once, and the behaviour suite makes rows of
-- app.entitlement and app.module_state again and again.
INSERT INTO app.module (key, kind)
  SELECT 'leak_' || n, 'optional' FROM generate_series(1, 4000) AS n;
INSERT INTO app.permission (key, module_key, resource, action, effect, scopes, description)
  SELECT 'leak_' || n || '.thing.read', 'leak_' || n, 'thing', 'read', 'read', ARRAY['organization'],
         'Read'
  FROM generate_series(1, 3) AS n;
-- One with two scopes: the behaviour suite changes the scope of a grant from one to the other.
INSERT INTO app.permission (key, module_key, resource, action, effect, scopes, description)
  VALUES ('leak_1.wide.read', 'leak_1', 'wide', 'read', 'read', ARRAY['own', 'organization'], 'Read');
-- Where the row factories of the two tenant tables take the next module from, each table its own.
-- As many as there are modules, and no CYCLE: running out is an error that says so.
CREATE SEQUENCE app.leak_entitlement_modules MAXVALUE 4000;
CREATE SEQUENCE app.leak_module_state_modules MAXVALUE 4000;
