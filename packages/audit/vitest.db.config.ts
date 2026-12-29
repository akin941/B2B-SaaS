// Integration tests against the Compose database (`pnpm db:up` first).
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.db.test.ts'],
    fileParallelism: false,
    // Scratch databases are created and migrated inside tests.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
