// The leak gate (`pnpm test:leak`), against the Compose database (`pnpm db:up` first). Run by
// Vitest directly, never through Turborepo, so no result is ever cached.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  test: {
    include: ['test/leak-gate/**/*.test.ts'],
    // Some red cases change roles, which are cluster-wide: no other file may audit meanwhile.
    fileParallelism: false,
    // Cases that run at once each have a database of their own. About 6 connections apiece, of the
    // 100 the server allows.
    maxConcurrency: 8,
    // Every red case is listed by name in the log.
    reporters: ['verbose'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
