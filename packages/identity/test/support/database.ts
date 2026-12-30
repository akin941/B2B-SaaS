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
import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import type { AuthSettings } from '../../src/index.ts';
import type { Hashing } from '../../src/password-hash.ts';

export interface TestDatabase {
  readonly scratch: ScratchDb;
  readonly superuser: Awaited<ReturnType<ScratchDb['connect']>>;
  readonly db: Db;
  readonly auth: AuthDb;
  close(): Promise<void>;
}

export async function openTestDatabase(): Promise<TestDatabase> {
  const scratch = await createScratchDatabase({
    migrationRoots: ['platform', 'audit', 'organization', 'identity', 'authz'].map((name) =>
      resolve(repositoryRoot, 'packages', name, 'migrations'),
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

export const testSettings = (change: Partial<AuthSettings> = {}): AuthSettings => ({
  secret: new Secret(randomBytes(32).toString('hex')),
  origin: 'https://app.example.test',
  allowInsecureLoopback: false,
  idleTimeoutMs: 12 * 60 * 60_000,
  absoluteTimeoutMs: 7 * 24 * 60 * 60_000,
  maxParallelHashes: 2,
  hashWaitMs: 30_000,
  ...change,
});

const digest = (password: string) => createHash('sha256').update(password).digest('hex');
/**
 * In place of a real hash, which takes 128 MiB and a good part of a second: for the tests in which
 * passwords only have to be told apart. password-hash.test.ts and one sign-in use the real one.
 */
export const QUICK_HASHING: Hashing = {
  hash: (password) => Promise.resolve(digest(password)),
  verify: ({ hash, password }) => Promise.resolve(hash === digest(password)),
};

/** `db`, but its nth transaction ends in `failure`: before it began, or after it was committed. */
export function failing(
  db: AuthDb,
  nth: number,
  when: 'before' | 'after',
  failure: Error,
  last = nth,
): AuthDb {
  let calls = 0;
  const wrap = async <T>(run: () => Promise<T>): Promise<T> => {
    calls += 1;
    const fails = calls >= nth && calls <= last;
    if (fails && when === 'before') throw failure;
    const result = await run();
    if (fails) throw failure;
    return result;
  };
  return {
    withAuthTx: (fn) => wrap(() => db.withAuthTx(fn)),
    withUserTx: (id, fn) => wrap(() => db.withUserTx(id, fn)),
    ping: () => db.ping(),
    close: () => db.close(),
  };
}
