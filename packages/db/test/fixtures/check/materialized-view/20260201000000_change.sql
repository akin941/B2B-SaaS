CREATE MATERIALIZED VIEW app.item_total AS SELECT count(*) AS n FROM app.item;
