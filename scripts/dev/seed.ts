/**
 * `pnpm db:seed`, after `pnpm db:migrate`: the two fixture tenants, and a password for every person.
 *
 * The one file besides tests that may know both the test package and the authentication adapter
 * (.dependency-cruiser.cjs, `seed-*`). It belongs to no package, ships with nothing, and nothing may
 * import it. The refusals come first (seed-command.ts): the adapter is loaded only once the
 * database has been found local, empty and seeded.
 */
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Secret } from '../../packages/config/src/index.ts';
import {
  giveFixturePasswords,
  runSeed,
  type SeededPeople,
} from '../../packages/testing/src/index.ts';

type Env = Readonly<Record<string, string | undefined>>;

/** Git-ignored, as every file there. */
const PASSWORDS = resolve(import.meta.dirname, '../../infra/compose/.secrets/fixture-users.json');

async function givePasswords({ authDb, users }: SeededPeople, file: string, env: Env) {
  const { finishUser } = await import('../../packages/identity/src/index.ts');
  const { createBetterAuthPort } = await import('../../packages/identity/src/better-auth/index.ts');
  // Nobody signs in here, so nothing is ever signed with this secret.
  const auth = await createBetterAuthPort(authDb, {
    secret: new Secret(randomBytes(32).toString('hex')),
    ...{ origin: 'https://seed.invalid', allowInsecureLoopback: false },
    ...{ idleTimeoutMs: 60_000, absoluteTimeoutMs: 60_000 },
    ...{ maxParallelHashes: 1, hashWaitMs: 0 },
  });
  const give = (id: (typeof users)[number]['id'], password: Secret) =>
    finishUser({ db: authDb, auth }, id, password);
  await giveFixturePasswords(users, give, file, env);
}

/** `database` and `file` name others, for the tests. */
export async function seed(
  env: Env | undefined,
  print: (line: string) => void,
  { database, file = PASSWORDS }: { readonly database?: string; readonly file?: string } = {},
): Promise<void> {
  await runSeed(env, print, database, (people, local) => givePasswords(people, file, local));
  // Where, never what.
  print(`db:seed: passwords in ${file}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    await seed(undefined, (line) => {
      console.log(line);
    });
  } catch (error) {
    // The message only: a driver error object also carries statements and row values.
    console.error(`db:seed: failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    process.exitCode = 1;
  }
}
