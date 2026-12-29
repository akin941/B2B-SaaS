// Lists the cases of the real mutation file with no database (scripts/ci/__tests__/leak-mutation-shards.test.ts):
// only the module that opens the databases is replaced.
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import leak from '../../../vitest.leak.config.ts';

export default defineConfig({
  root: resolve(import.meta.dirname, '../../..'),
  resolve: {
    alias: [
      {
        find: /^\.\/behaviour-database\.ts$/,
        replacement: resolve(import.meta.dirname, 'database.ts'),
      },
    ],
  },
  test: {
    // Those of the real run, so that the marking of a sharded run is tested as it is registered.
    reporters: leak.test?.reporters ?? [],
    include: ['test/leak-gate/mutation.db.test.ts'],
    // Whole names in the titles: cut off, some cases would look alike.
    taskTitleValueFormatTruncate: 1000,
  },
});
