ALTER TABLE app.slot ADD COLUMN extra int;
ALTER TABLE app.slot DROP CONSTRAINT slot_code_key;
ALTER TABLE app.slot ADD CONSTRAINT slot_code_key UNIQUE (extra);
