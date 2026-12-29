// Integration tests against the Compose database (`pnpm db:up` first).
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.db.test.ts'],
    // One seeded database for the run; each file copies it.
    globalSetup: ['../testing/src/database/seeded-setup.ts'],
    fileParallelism: false,
    // Scratch databases, workers and processes are started inside tests.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
