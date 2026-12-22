DROP FUNCTION app.greet(int);
CREATE FUNCTION app.greet(n int) RETURNS text LANGUAGE sql RETURN repeat('a', n);
GRANT EXECUTE ON FUNCTION app.greet(int) TO app_runtime;
