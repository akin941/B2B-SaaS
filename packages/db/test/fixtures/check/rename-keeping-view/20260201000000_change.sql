-- contract: 20260101000000_base.sql covers table app.item -- no release uses it any more
ALTER TABLE app.item RENAME TO item2;
CREATE VIEW app.item WITH (security_invoker = true) AS SELECT * FROM app.item2;
