/** Both gates on a database of the local or CI Compose cluster, as the application opens them. */
import { Secret } from '@aibos/config';
import type { Db } from '@aibos/db';
import { createAuthDb, createDb, type AuthDb } from '@aibos/db/bootstrap';
import { localConnection } from '@aibos/db/test-support';

export interface Gates {
  readonly db: Db;
  readonly authDb: AuthDb;
  close(): Promise<void>;
}

export async function openGates(
  database: string | undefined,
  via: 'direct' | 'pooler',
  env?: Readonly<Record<string, string | undefined>>,
): Promise<Gates> {
  const config = (role: 'app_runtime' | 'app_auth') => {
    const target = { role, via, ...(database !== undefined && { database }) };
    const connection = env ? localConnection(target, env) : localConnection(target);
    const { host = '', port = 0, user = '', password } = connection;
    return {
      ...{ host, port, user, poolSize: 2 },
      database: connection.database ?? '',
      password: new Secret(password as string),
    };
  };
  const db = await createDb(config('app_runtime'));
  const authDb = await createAuthDb(config('app_auth')).catch(async (error: unknown) => {
    await db.close();
    throw error;
  });
  return {
    db,
    authDb,
    close: async () => {
      await Promise.all([db.close(), authDb.close()]);
    },
  };
}
