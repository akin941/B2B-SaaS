DROP VIEW report.item_label;
CREATE MATERIALIZED VIEW report.item_label AS SELECT id, label FROM app.item;
GRANT SELECT ON report.item_label TO app_runtime;
