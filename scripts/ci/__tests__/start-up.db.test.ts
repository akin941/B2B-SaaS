/**
 * Start-up as a process of its own: with a wrong role or without its secret it must end with an
 * error that names the problem, and print no secret whatever happens.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createScratchDatabase,
  localConnection,
  type ScratchDb,
} from '../../../packages/db/src/test-support/index.ts';
import { root, run } from './helpers.ts';

const directory = mkdtempSync(join(tmpdir(), 'start-up-'));
let scratch: ScratchDb;

beforeAll(async () => {
  scratch = await createScratchDatabase();
});

afterAll(async () => {
  await scratch.drop();
  rmSync(directory, { recursive: true, force: true });
});

type Target = Parameters<typeof localConnection>[0];

const passwordFile = (role: Target['role']) =>
  join(root, 'infra/compose/.secrets', `${role === 'superuser' ? 'postgres' : role}_password`);

function start(
  role: Target['role'],
  via: 'direct' | 'pooler',
  change: Record<string, string> = {},
) {
  const { host = '', port = 0, user = '' } = localConnection({ role, database: scratch.name, via });
  const { status, stdout, stderr } = run(
    process.execPath,
    [join(root, 'packages/db/test/start-up/process.ts')],
    {
      env: {
        ...{ DB_HOST: host, DB_PORT: String(port), DB_NAME: scratch.name, DB_USER: user },
        DB_PASSWORD_FILE: passwordFile(role),
        ...change,
      },
    },
  );
  const output = stdout + stderr;
  expect(output).not.toContain(readFileSync(passwordFile(role), 'utf8').trimEnd());
  return { status, output };
}

const file = (name: string, content: string): string => {
  const path = join(directory, name);
  writeFileSync(path, content);
  return path;
};

describe('start-up', () => {
  it.each(['pooler', 'direct'] as const)('succeeds with the right setup: %s', (via) => {
    const { status, output } = start('app_runtime', via);
    expect(output).toContain('started');
    // Printed twice, by inspect and as JSON.
    expect(output.match(/\[secret\]/g)).toHaveLength(2);
    expect(status).toBe(0);
  });

  it('takes nothing from the driver’s own variables', () => {
    const wrong = randomBytes(12).toString('hex');
    const { status, output } = start('app_runtime', 'pooler', {
      ...{ PGHOST: 'nowhere.invalid', PGPORT: '1', PGUSER: 'nobody', PGDATABASE: 'nothing' },
      ...{ PGPASSWORD: wrong, PGAPPNAME: 'other', PGCLIENTENCODING: 'LATIN1' },
    });
    expect(output).toContain('started');
    expect(output).not.toContain(wrong);
    expect(status).toBe(0);
  });

  const typed = randomBytes(12).toString('hex');
  it.each<[string, () => ReturnType<typeof start>, string]>([
    ['the owner role', () => start('app_owner', 'direct'), 'owns-schema'],
    ['a superuser', () => start('superuser', 'direct'), 'superuser'],
    [
      'a missing password file',
      () => start('app_runtime', 'pooler', { DB_PASSWORD_FILE: join(directory, 'gone') }),
      'DB_PASSWORD_FILE names a file that cannot be read',
    ],
    [
      'no password file named',
      () => start('app_runtime', 'pooler', { DB_PASSWORD_FILE: '' }),
      'DB_PASSWORD_FILE is missing',
    ],
    [
      'an empty file',
      () => start('app_runtime', 'pooler', { DB_PASSWORD_FILE: file('empty', '') }),
      'DB_PASSWORD_FILE names an empty file',
    ],
    [
      'a placeholder',
      () => start('app_runtime', 'pooler', { DB_PASSWORD_FILE: file('new', 'changeme\n') }),
      'DB_PASSWORD_FILE names a file with a placeholder',
    ],
    [
      'the password in the environment',
      () => start('app_runtime', 'pooler', { DB_PASSWORD: typed }),
      'DB_PASSWORD must not be set',
    ],
    [
      'a wrong password',
      () => start('app_runtime', 'pooler', { DB_PASSWORD_FILE: file('wrong', typed) }),
      'Database check "connection" failed',
    ],
    [
      'a tenant set for every session',
      () => start('app_runtime', 'direct', { PGOPTIONS: '-c app.tenant_id=x' }),
      'Must not be set in the environment: PGOPTIONS',
    ],
  ])('fails with %s and says so', (_, attempt, message) => {
    const { status, output } = attempt();
    expect(output).toContain(message);
    expect(output).not.toContain('started');
    expect(output).not.toContain(typed);
    expect(status).toBe(1);
  });
});

describe('a query that nobody awaited', () => {
  const samples = join(root, 'packages/testing/fixtures/migrations');
  let database: ScratchDb;
  beforeAll(async () => {
    database = await createScratchDatabase({ migrationRoots: [samples] });
  });
  afterAll(async () => {
    await database.drop();
  });
  const forget = (what: string) => {
    const script = join(root, 'packages/db/test/start-up/unawaited.ts');
    return run(process.execPath, [script, what, database.name]);
  };

  it.each(['early', 'late'])(
    'fails the transaction, commits nothing and does not end the process: %s',
    (what) => {
      const { status, stdout, stderr } = forget(what);
      expect(stdout).toBe('rejected: TenantTxAbortedError\nalive, 0 row(s)\n');
      expect(stderr).toContain('UnawaitedQueryWarning');
      expect(stderr).toContain('22012');
      expect(status).toBe(0);
    },
  );

  // The gate answers for its queries only.
  it.each([
    ['other', 'not of the gate'],
    ['returned', 'division by zero'],
  ])('leaves every other unheard rejection alone: %s', (what, message) => {
    const { status, stdout, stderr } = forget(what);
    expect(stderr).toContain(message);
    expect(stdout).not.toContain('alive');
    expect(status).toBe(1);
  });
});
