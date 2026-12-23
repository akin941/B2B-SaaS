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
  const script = join(root, 'packages/db/test/start-up/unawaited.ts');
  const forget = (what: string, options: string[] = [], env: Record<string, string> = {}) =>
    run(process.execPath, [...options, script, what, database.name], { env });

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

  it('ends the process on an unrelated error after a COMMIT, whatever used the closed handle', () => {
    const { status, stdout, stderr } = forget('misused');
    expect(stdout).toBe('resolved\nTenantTxClosedError\n');
    expect(stderr).toContain('a bug of its own');
    expect(status).toBe(1);
  });

  // The gate cannot tell a translated error from an unrelated one once the transaction committed.
  it('ends the process on a translated error of the closed handle after a COMMIT', () => {
    const { status, stdout, stderr } = forget('translated-late');
    expect(stdout).toBe('resolved\nTenantTxClosedError\n');
    expect(stderr).toContain('late was translated');
    expect(status).toBe(1);
  });

  it('only warns of the untranslated error of the closed handle after a COMMIT', () => {
    const { status, stdout, stderr } = forget('untranslated-late');
    expect(stdout).toBe('resolved\nTenantTxClosedError\nalive, 0 row(s)\n');
    expect(stderr).toMatch(/UnawaitedQueryWarning: .*: TenantTxClosedError/);
    expect(status).toBe(0);
  });

  it('says where the forgotten error was made, and never its message', () => {
    const { stderr } = forget('translated');
    expect(stderr).toMatch(
      /UnawaitedQueryWarning: Nobody awaited .*: Error at \S*start-up\/unawaited\.ts:\d+:\d+\n/,
    );
    expect(stderr).not.toContain('translated');
  });

  // Two services are started, each with an error of its own for a failed statement. The second one
  // always fails, because the first has ended the transaction, and nobody listens to it any more.
  it.each([
    ['translated', 'rejected: Error: first was translated'],
    ['hidden', 'rejected: TenantTxAbortedError'],
    ['outrun', 'rejected: Error: of the callback'],
  ])('does not end the process when a service translates the error: %s', (what, outcome) => {
    const { status, stdout, stderr } = forget(what);
    expect(stdout).toBe(`${outcome}\nalive, 0 row(s)\n`);
    expect(stderr).toContain('UnawaitedQueryWarning');
    expect(stderr).not.toContain('translated');
    expect(status).toBe(0);
  });

  it.each(['pre-login', 'pre-login-translated'])(
    'does not end the process in a transaction of the pre-login role: %s',
    (what) => {
      const { status, stdout, stderr } = forget(what);
      expect(stdout).toBe('rejected: TenantTxAbortedError\nalive, 0 row(s)\n');
      expect(stderr).toContain('UnawaitedQueryWarning');
      expect(stderr).not.toContain('it was translated');
      expect(status).toBe(0);
    },
  );

  /** README.md of packages/db, "Yakalanmamış retler". */
  describe('with other owners of the process-wide policy', () => {
    const other = { OTHER_LISTENER: '1' };
    it.each<[string, string, string[], Record<string, string>, 'lives' | 'ends']>([
      ['another listener, a query of the gate', 'early', [], other, 'lives'],
      ['another listener, an unrelated rejection', 'other', [], other, 'lives'],
      ['warn, a query of the gate', 'early', ['--unhandled-rejections=warn'], {}, 'lives'],
      ['warn, an unrelated rejection', 'other', ['--unhandled-rejections=warn'], {}, 'ends'],
      ['none, a query of the gate', 'early', ['--unhandled-rejections=none'], {}, 'lives'],
      ['none, an unrelated rejection', 'other', ['--unhandled-rejections=none'], {}, 'ends'],
      ['strict, a query of the gate', 'early', ['--unhandled-rejections=strict'], {}, 'ends'],
      ['strict, an unrelated rejection', 'other', ['--unhandled-rejections=strict'], {}, 'ends'],
    ])('%s', (_, what, options, env, expected) => {
      const { status, stdout } = forget(what, options, env);
      expect(stdout.includes('alive')).toBe(expected === 'lives');
      expect(stdout.includes('the other listener')).toBe('OTHER_LISTENER' in env);
      expect(status).toBe(expected === 'lives' ? 0 : 1);
    });

    it.each([
      ['early', 'exit 0'],
      ['other', 'error not of the gate, exit 1'],
    ])('a worker thread decides for itself alone: %s', (what, expected) => {
      const parent = `
        const { Worker } = require('node:worker_threads');
        const worker = new Worker(${JSON.stringify(script)}, { argv: ${JSON.stringify([what, database.name])} });
        let failed = '';
        worker.on('error', (error) => { failed = 'error ' + error.message + ', '; });
        worker.on('exit', (code) => { console.log(failed + 'exit ' + code); });`;
      const { status, stdout } = run(process.execPath, ['-e', parent]);
      expect(stdout.trimEnd().split('\n').at(-1)).toBe(expected);
      // The process that started it goes on.
      expect(status).toBe(0);
    });
  });

  // As two versions of the package in one process would be.
  describe('with two copies of the package loaded', () => {
    const source = readFileSync(join(root, 'packages/db/src/gate/unawaited.ts'), 'utf8');
    for (const name of ['first.ts', 'second.ts']) file(name, source);
    const main = file(
      'main.ts',
      `import * as first from './first.ts';
       import * as second from './second.ts';
       const what = process.argv[2];
       for (const copy of [first, second]) copy.watchUnawaited(() => false);
       const error = new Error(what === 'disguised' ? 'x\\n    at private (/data/of/a/tenant:1:1)' : 'unrelated');
       if (what === 'disguised') first.observed(error);
       if (what === 'first') first.observed(error);
       if (what === 'second') second.observed(error);
       void Promise.reject(error);
       setTimeout(() => { console.log('alive'); }, 50);\n`,
    );
    const both = (what: string) => run(process.execPath, [main, what]);

    it('ends the process on an unrelated rejection', () => {
      const { status, stdout, stderr } = both('unrelated');
      expect(stderr).toContain('unrelated');
      expect(stdout).not.toContain('alive');
      expect(status).toBe(1);
    });

    it('is not misled by a message that looks like a line of the stack', () => {
      const { stdout, stderr } = both('disguised');
      expect(stdout).toBe('alive\n');
      expect(stderr).toMatch(/: Error at \S*main\.ts:\d+:\d+\n/);
      expect(stderr).not.toContain('tenant:1');
    });

    it.each(['first', 'second'])('knows the errors of the %s', (which) => {
      const { status, stdout, stderr } = both(which);
      expect(stdout).toBe('alive\n');
      expect(stderr).toContain('UnawaitedQueryWarning');
      expect(status).toBe(0);
    });
  });
});
