import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ScratchRefusedError } from '@aibos/db/test-support';
import { buildTwoTenantFixture, giveFixturePasswords } from './index.js';

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'fixture-passwords-'));
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

const { users } = buildTwoTenantFixture();
const LOCAL = { AIBOS_DB_HOST: '127.0.0.1', COMPOSE_PROJECT_NAME: 'aibos-dev' };
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;

it('gives every person of the fixture a password of their own, and writes it for one reader', async () => {
  const file = join(directory, 'fixture-users.json');
  // What another run left, open to everybody.
  writeFileSync(file, '{}', { mode: 0o644 });
  const given = new Map<string, string>();
  await giveFixturePasswords(
    users,
    (id, password) => {
      // Written down before it is in use.
      expect(Object.values(read(file))).toContain(password.reveal());
      return Promise.resolve(given.set(id, password.reveal()));
    },
    file,
    LOCAL,
  );
  expect(read(file)).toEqual(
    Object.fromEntries(users.map(({ id, email }) => [email, given.get(id)])),
  );
  expect(users.length).toBeGreaterThan(1);
  expect(new Set(given.values()).size).toBe(users.length);
  for (const password of given.values()) expect(password).toMatch(/^[\w-]{24}$/);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readdirSync(directory)).toEqual(['fixture-users.json']);
});

it('fails where a password could not be given', async () => {
  const failure = new Error('no answer');
  const give = () => Promise.reject(failure);
  const call = giveFixturePasswords(users, give, join(directory, 'x'), LOCAL);
  await expect(call).rejects.toBe(failure);
});

it.each([
  ['another machine', { AIBOS_DB_HOST: 'db.example.test' }],
  ['a project that is not for development', { COMPOSE_PROJECT_NAME: 'aibos' }],
  ['a project that only contains the ending', { COMPOSE_PROJECT_NAME: 'aibos-dev-copy' }],
])('gives and writes nothing for %s', async (_, change) => {
  const file = join(directory, 'fixture-users.json');
  let given = 0;
  const give = () => Promise.resolve((given += 1));
  const call = giveFixturePasswords(users, give, file, { ...LOCAL, ...change });
  await expect(call).rejects.toThrow(ScratchRefusedError);
  expect(given).toBe(0);
  expect(readdirSync(directory)).toEqual([]);
});
