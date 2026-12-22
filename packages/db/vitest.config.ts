// Unit tests only: they must run with no database. Integration tests are `*.db.test.ts`.
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: { exclude: [...configDefaults.exclude, '**/*.db.test.ts'] },
});
