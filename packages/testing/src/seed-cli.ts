/** `pnpm db:seed`, after `pnpm db:migrate`. See seed-command.ts. */
import { localEnv } from '@aibos/db/test-support';
import { runSeed } from './seed-command.ts';

try {
  await runSeed(localEnv(), (line) => {
    console.log(line);
  });
} catch (error) {
  // The message only: a driver error object also carries statements and row values.
  console.error(`db:seed: failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exitCode = 1;
}
