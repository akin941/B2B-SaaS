/** A scratch database with the real tables, and what the tests of signing in need on it. */
import { Secret } from '@aibos/config';
import { newId } from '@aibos/contracts';
import { createAuthDb, createDb, type AuthDb } from '@aibos/db/bootstrap';
import type { Db } from '@aibos/db';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

export interface TestDatabase {
  readonly scratch: ScratchDb;
  readonly superuser: Awaited<ReturnType<ScratchDb['connect']>>;
  readonly db: Db;
  readonly auth: AuthDb;
  close(): Promise<void>;
}

export async function openTestDatabase(): Promise<TestDatabase> {
  const scratch = await createScratchDatabase({
    migrationRoots: ['packages/platform/migrations', 'packages/identity/migrations'].map((root) =>
      resolve(repositoryRoot, root),
    ),
  });
  const configFor = (role: 'app_runtime' | 'app_auth') => {
    const target = { role, database: scratch.name, via: 'pooler' } as const;
    const { host = '', port = 0, user = '', password } = localConnection(target);
    return { host, port, user, database: scratch.name, password: new Secret(password as string) };
  };
  const superuser = await scratch.connect('superuser');
  const db = await createDb(configFor('app_runtime'));
  const auth = await createAuthDb(configFor('app_auth'));
  return {
    ...{ scratch, superuser, db, auth },
    close: async () => {
      await Promise.all([db.close(), auth.close(), superuser.end()]);
      await scratch.drop();
    },
  };
}

/** Made when the test runs: nothing that looks like a credential is written down. */
export const randomPassword = (): Secret => new Secret(randomBytes(18).toString('base64url'));
export const randomEmail = (): string => `${newId()}@example.test`;
