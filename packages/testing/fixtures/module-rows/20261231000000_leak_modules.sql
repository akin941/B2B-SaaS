-- Rows of the two global catalogue tables for the leak gate, which the application cannot write.
-- Many optional modules: a tenant takes each at most once, and the behaviour suite makes rows of
-- app.entitlement and app.module_state again and again.
INSERT INTO app.module (key, kind)
  SELECT 'leak_' || n, 'optional' FROM generate_series(1, 4000) AS n;
INSERT INTO app.permission (key, module_key, resource, action, effect, scopes, description)
  SELECT 'leak_' || n || '.thing.read', 'leak_' || n, 'thing', 'read', 'read', ARRAY['organization'],
         'Read'
  FROM generate_series(1, 3) AS n;
