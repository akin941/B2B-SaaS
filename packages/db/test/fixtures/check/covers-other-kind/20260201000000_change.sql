-- contract: 20260101000000_base.sql covers column app.item.note -- no release uses it any more
ALTER TABLE app.item DROP COLUMN note;
CREATE TRIGGER note BEFORE UPDATE ON app.item FOR EACH ROW EXECUTE FUNCTION app.touch();
