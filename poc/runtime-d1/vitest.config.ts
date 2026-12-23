// Unit tests only: they must run with no database. `*.db.test.ts` runs through `pnpm test:db`.
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: { exclude: [...configDefaults.exclude, '**/*.db.test.ts'] },
});
