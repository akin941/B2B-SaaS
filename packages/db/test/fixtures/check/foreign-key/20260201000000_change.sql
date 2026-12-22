ALTER TABLE app.item ADD CONSTRAINT item_category_fk FOREIGN KEY (id) REFERENCES app.category;
