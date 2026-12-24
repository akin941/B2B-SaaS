/** The passwords of `pnpm db:seed`. What it seeds, and refuses, is tested in packages/testing. */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Secret } from '../../packages/config/src/index.ts';
import { UserId } from '../../packages/contracts/src/index.ts';
import { createAuthDb, type AuthDb } from '../../packages/db/src/bootstrap/index.ts';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '../../packages/db/src/test-support/index.ts';
import { createBetterAuthPort } from '../../packages/identity/src/better-auth/index.ts';
import { findUserByEmail, resolveUser, setUserStatus } from '../../packages/identity/src/index.ts';
import { buildTwoTenantFixture } from '../../packages/testing/src/index.ts';
import { seed } from './seed.ts';

const { users } = buildTwoTenantFixture();
let scratch: ScratchDb;
let directory: string;
let file: string;
beforeEach(async () => {
  scratch = await createScratchDatabase({
    migrationRoots: ['platform', 'audit', 'organization', 'identity'].map((name) =>
      join(repositoryRoot, 'packages', name, 'migrations'),
    ),
  });
  directory = mkdtempSync(join(tmpdir(), 'seed-'));
  file = join(directory, 'fixture-users.json');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
  await scratch.drop();
});

const run = async (env?: Record<string, string>) => {
  const lines: string[] = [];
  const options = { database: scratch.name, file };
  await seed(env, (line) => lines.push(line), options);
  return lines;
};
const read = () => JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;

async function withPort(
  work: (
    db: AuthDb,
    signIn: (email: string) => Promise<UserId | null>,
    disable: (email: string) => Promise<void>,
  ) => Promise<void>,
) {
  const target = { role: 'app_auth', database: scratch.name, via: 'pooler' } as const;
  const { host = '', port = 0, user = '', password } = localConnection(target);
  const db = await createAuthDb({
    ...{ host, port, user, database: scratch.name },
    password: new Secret(password as string),
  });
  try {
    const auth = await createBetterAuthPort(db, {
      secret: new Secret(randomBytes(32).toString('hex')),
      ...{ origin: 'https://app.example.test', allowInsecureLoopback: false },
      ...{ idleTimeoutMs: 60_000, absoluteTimeoutMs: 60_000 },
      ...{ maxParallelHashes: 2, hashWaitMs: 30_000 },
    });
    const signIn = async (email: string) => {
      const given = read()[email] ?? '';
      const result = await auth.signIn({ email, password: given, clientIp: '10.0.0.1' });
      return result.ok ? resolveUser(db, result.session) : null;
    };
    const disable = async (email: string) => {
      const person = await db.withAuthTx((tx) => findUserByEmail(tx, email));
      if (!person) throw new Error('nobody');
      await setUserStatus({ db, auth }, person.id, person.version, 'disabled');
    };
    await work(db, signIn, disable);
  } finally {
    await db.close();
  }
}

// One real password hash for every person, on a machine that may be busy.
const LIMIT = 300_000;

it(
  'gives everybody a password that works, says where they are and never what',
  { timeout: LIMIT },
  async () => {
    const lines = await run();
    expect(lines.at(-1)).toBe(`db:seed: passwords in ${file}`);
    const passwords = read();
    expect(Object.keys(passwords).sort()).toEqual(users.map(({ email }) => email).sort());
    for (const password of Object.values(passwords))
      expect(lines.join('\n')).not.toContain(password);
    expect(statSync(file).mode & 0o777).toBe(0o600);

    const [one, other] = users;
    if (!one || !other) throw new Error('no people');
    await withPort(async (_, signIn, disable) => {
      expect(await signIn(one.email)).toBe(one.id);
      await disable(one.email);
      expect(await signIn(one.email)).toBeNull();
      expect(await signIn(other.email)).toBe(other.id);
    });

    // A second run is refused, and the passwords in use stay the ones in the file.
    const before = readFileSync(file, 'utf8');
    await expect(run()).rejects.toThrow('holds a person');
    expect(readFileSync(file, 'utf8')).toBe(before);
  },
);

it(
  'names the remedy when the passwords could not be given, and is refused from then on',
  { timeout: LIMIT },
  async () => {
    // The adapter does not start with it: something that fails once the persons are there.
    vi.stubEnv('BETTER_AUTH_SECRET', 'x');
    await expect(run()).rejects.toThrow(
      /persons are there, but not all have a password \(AuthConfigError\).*pnpm db:reset.*pnpm db:seed/,
    );
    expect(existsSync(file)).toBe(false);
    vi.unstubAllEnvs();
    await expect(run()).rejects.toThrow('holds a person');
    expect(existsSync(file)).toBe(false);
  },
);

it('writes no file for a database that is not for development', async () => {
  const foreign = { ...process.env, COMPOSE_PROJECT_NAME: 'aibos-prod' } as Record<string, string>;
  await expect(run(foreign)).rejects.toThrow('db:seed runs only against a loopback host');
  expect(existsSync(file)).toBe(false);
});
