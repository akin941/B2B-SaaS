// Integration tests against the Compose database (`pnpm db:up` first). The leak gate has a
// configuration of its own.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/database/**/*.db.test.ts'],
    globalSetup: ['src/database/seeded-setup.ts'],
    fileParallelism: false,
    // Scratch databases are created and migrated inside tests.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
