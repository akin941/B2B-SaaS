/**
 * A process that starts the way the server will: configuration, then `createDb`, then work. Run by
 * scripts/ci/__tests__/start-up.db.test.ts, because code under packages/ starts no processes.
 */
import { loadConfig, secret } from '@aibos/config';
import { inspect } from 'node:util';
import { z } from 'zod';
import { createDb } from '../../src/bootstrap/index.ts';

const schema = z.object({
  DB_HOST: z.string(),
  DB_PORT: z.coerce.number().int(),
  DB_NAME: z.string(),
  DB_USER: z.string(),
  DB_PASSWORD: secret(),
});

try {
  const config = loadConfig(schema, process.env);
  console.log(inspect(config), JSON.stringify(config));
  const db = await createDb({
    host: config.DB_HOST,
    port: config.DB_PORT,
    database: config.DB_NAME,
    user: config.DB_USER,
    password: config.DB_PASSWORD,
  });
  console.log('started');
  await db.close();
} catch (error) {
  // All of it, which is more than a real server should print.
  console.error(inspect(error, { depth: 9, showHidden: true }));
  process.exitCode = 1;
}
