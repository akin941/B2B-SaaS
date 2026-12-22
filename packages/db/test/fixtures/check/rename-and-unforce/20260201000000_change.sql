-- contract: 20260101000000_base.sql covers table app.item -- no release uses it any more
ALTER TABLE app.item RENAME TO item2;
ALTER TABLE app.item2 NO FORCE ROW LEVEL SECURITY;
