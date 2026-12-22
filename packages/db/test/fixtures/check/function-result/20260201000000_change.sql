DROP FUNCTION app.item_code(int);
CREATE FUNCTION app.item_code(int) RETURNS varchar LANGUAGE sql IMMUTABLE RETURN $1::varchar;
GRANT EXECUTE ON FUNCTION app.item_code(int) TO app_runtime;
