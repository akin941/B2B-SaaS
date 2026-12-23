/** Passwords for the people of a seeded development database. Tests make their own. */
import { Secret } from '@aibos/config';
import { assertScratchAllowed } from '@aibos/db/test-support';
import { randomBytes } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';

/**
 * Gives every person a random password, and writes them down as `{ "<e-mail>": "<password>" }` in a
 * file that only its owner reads. The file comes first: a password that is in use and written
 * nowhere is of no use to anybody. Never prints one.
 *
 * `give` is `finishUser` of packages/identity. `env` says which database that works on, as
 * `localEnv` reads it.
 *
 * @throws ScratchRefusedError unless that is a database on this machine whose Compose project ends
 * in -dev or -ci: whoever reads the file could sign in as anybody
 */
export async function giveFixturePasswords<Id>(
  people: readonly { readonly id: Id; readonly email: string }[],
  give: (id: Id, password: Secret) => Promise<unknown>,
  file: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  // As defence in depth: the command that seeds has checked it already.
  assertScratchAllowed(env);
  const passwords = people.map(({ id, email }) => ({
    ...{ id, email },
    password: randomBytes(18).toString('base64url'),
  }));
  const listed = Object.fromEntries(passwords.map(({ email, password }) => [email, password]));
  // A new file, so that its mode is this one, whatever was there before.
  const fresh = `${file}.${randomBytes(6).toString('hex')}`;
  writeFileSync(fresh, `${JSON.stringify(listed, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  renameSync(fresh, file);
  for (const { id, password } of passwords) await give(id, new Secret(password));
}
