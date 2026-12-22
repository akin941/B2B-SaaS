ALTER TABLE app.item ADD CONSTRAINT item_label_short CHECK (length(label) < 10) NOT VALID;
