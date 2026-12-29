-- isolation: 20260101000000_base.sql covers policy app.item.item_all; policy app.item.item_every -- reviewed rewrite
ALTER POLICY item_all ON app.item RENAME TO item_every;
