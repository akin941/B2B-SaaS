-- Test only: a leak, for the test that `pnpm test:leak` itself fails on one
-- (scripts/ci/__tests__/leak-gate.db.test.ts). Never a root of `pnpm db:migrate`.
CREATE POLICY open_to_all ON app.leak_sample FOR ALL TO app_runtime USING (true);
