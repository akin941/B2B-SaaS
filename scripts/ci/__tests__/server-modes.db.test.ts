/**
 * The server as a process of its own: what each mode starts with, what it refuses, and how it ends.
 * The worker has a file of its own: event-worker.db.test.ts.
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createScratchDatabase,
  localConnection,
  type ScratchDb,
} from '../../../packages/db/src/test-support/index.ts';
import { root } from './helpers.ts';

const main = resolve(root, 'apps/server/src/main.ts');

type Env = Record<string, string>;
type Role = 'app_runtime' | 'app_auth' | 'app_owner' | 'superuser';

const passwordFile = (role: Role): string =>
  resolve(root, 'infra/compose/.secrets', `${role === 'superuser' ? 'postgres' : role}_password`);

function target(database: string, role: Role, via: 'direct' | 'pooler'): Env {
  const { host = '', port = 0 } = localConnection({ role, via, database });
  return { DB_HOST: host, DB_PORT: String(port), DB_NAME: database };
}

const authSecret = resolve(root, 'infra/compose/.secrets/auth_secret');

const apiEnv = (
  database: string,
  role: Role = 'app_runtime',
  via: 'direct' | 'pooler' = role === 'app_runtime' ? 'pooler' : 'direct',
): Env => ({
  ...target(database, role, via),
  DB_USER: role === 'superuser' ? 'postgres' : role,
  DB_PASSWORD_FILE: passwordFile(role),
  DB_AUTH_PASSWORD_FILE: passwordFile('app_auth'),
  AUTH_SECRET_FILE: authSecret,
  AUTH_ORIGIN: 'https://app.example.test',
  HTTP_PORT: '0',
});

const migrateEnv = (database: string): Env => ({
  ...target(database, 'app_owner', 'direct'),
  DB_OWNER_PASSWORD_FILE: passwordFile('app_owner'),
});

const running = new Set<() => void>();
/** For `afterEach`: nothing that a failed test started stays. */
const killRunning = (): void => {
  for (const kill of running) kill();
};

interface Started {
  /** The exit code, or the signal that ended it. */
  readonly ended: Promise<number | NodeJS.Signals>;
  output(): string;
  signal(signal: NodeJS.Signals): void;
  /** The address once it listens; rejects if it ends before. */
  listening(): Promise<string>;
}

function start(args: string[], env: Env, nodeArgs: string[] = []): Started {
  const child = spawn(process.execPath, [...nodeArgs, main, ...args], {
    env: { PATH: process.env['PATH'] ?? '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const port = Promise.withResolvers<string>();
  const read = (chunk: Buffer) => {
    output += chunk.toString();
    const found = /listening on port (\d+)/.exec(output)?.[1];
    if (found) port.resolve(`http://127.0.0.1:${found}`);
  };
  child.stdout.on('data', read);
  child.stderr.on('data', read);
  const kill = () => child.kill('SIGKILL');
  running.add(kill);
  const ended = new Promise<number | NodeJS.Signals>((done) => {
    child.on('close', (code, signal) => {
      running.delete(kill);
      done(code ?? (signal as NodeJS.Signals));
      port.reject(new Error(`ended before it listened: ${output}`));
    });
  });
  port.promise.catch(() => undefined);
  return {
    ended,
    output: () => output,
    signal: (signal) => child.kill(signal),
    listening: () => port.promise,
  };
}

/** Runs a mode that ends by itself. */
async function run(args: string[], env: Env) {
  const started = start(args, env);
  const code = await started.ended;
  return { code, output: started.output() };
}

let scratch: ScratchDb;
const directory = mkdtempSync(join(tmpdir(), 'server-'));
/** A read of it blocks for good: who starts beside it has not opened it. */
const pipe = join(directory, 'owner-password');
const filler = join(directory, 'filler');
writeFileSync(filler, 'a'.repeat(40));
const open = join(directory, 'open');
writeFileSync(open, randomBytes(32).toString('hex'));
chmodSync(open, 0o666);

/** As a deployment leaves it: migrated, and the catalogue written, by the modes themselves. */
async function deployed() {
  const database = await createScratchDatabase();
  for (const mode of ['migrate', 'sync-catalogue']) {
    const { code, output } = await run([mode], migrateEnv(database.name));
    expect(code, output).toBe(0);
    expectNoSecret(output);
  }
  return database;
}

beforeAll(async () => {
  scratch = await deployed();
  execFileSync('mkfifo', [pipe]);
});

afterEach(killRunning);

afterAll(async () => {
  await scratch.drop();
  rmSync(directory, { recursive: true, force: true });
});

/** No secret, whatever the process said. */
function expectNoSecret(output: string): void {
  const passwords = (['app_runtime', 'app_auth', 'app_owner', 'superuser'] as const).map(
    passwordFile,
  );
  for (const file of [...passwords, authSecret]) {
    expect(output).not.toContain(readFileSync(file, 'utf8').trimEnd());
  }
}

describe('migrate', () => {
  it('works from zero, and again, and opens no Db', async () => {
    const empty = await createScratchDatabase();
    const owner = await empty.connect('app_owner');
    try {
      const journal = () =>
        owner.query<{ found: boolean }>(
          `SELECT to_regclass('migrations.kysely_migration') IS NOT NULL AS found`,
        );
      expect((await journal()).rows[0]?.found).toBe(false);
      for (let i = 0; i < 2; i++) {
        const { code, output } = await run(['migrate'], migrateEnv(empty.name));
        expectNoSecret(output);
        expect(code, output).toBe(0);
      }
      // The runner makes its own tables even without a migration file.
      const hashes = await owner.query(`SELECT to_regclass('migrations.file_hash')::text AS name`);
      expect(hashes.rows).toEqual([{ name: 'migrations.file_hash' }]);
    } finally {
      await owner.end();
      await empty.drop();
    }
  });

  it('refuses any role but the owner', async () => {
    const env = {
      ...migrateEnv(scratch.name),
      DB_OWNER_USER: 'app_runtime',
      DB_OWNER_PASSWORD_FILE: passwordFile('app_runtime'),
    };
    const { code, output } = await run(['migrate'], env);
    expectNoSecret(output);
    expect(output).toContain('Migrations run only as app_owner');
    expect(code).toBe(1);
  });

  it('needs the secret of the owner', async () => {
    const env = { ...migrateEnv(scratch.name), DB_OWNER_PASSWORD_FILE: '' };
    const { code, output } = await run(['migrate'], env);
    expect(output).toContain('DB_OWNER_PASSWORD_FILE is missing');
    expect(code).toBe(1);
  });
});

describe('a mode', () => {
  it.each([[[]], [['serve']], [['API']], [['api', 'worker']]])(
    'that is unknown or missing ends with 2: %j',
    async (args) => {
      const { code, output } = await run(args, apiEnv(scratch.name));
      expect(output).toContain('usage: main.ts api|worker|migrate');
      expect(code).toBe(2);
    },
  );
});

describe('api', () => {
  const ready = async (address: string) => {
    const reply = await fetch(`${address}/api/v1/health/ready`);
    return [reply.status, await reply.json()];
  };

  it.each(['pooler', 'direct'] as const)('serves and stops: %s', async (via) => {
    const server = start(['api'], apiEnv(scratch.name, 'app_runtime', via));
    const address = await server.listening();
    const live = await fetch(`${address}/api/v1/health/live`);
    expect([live.status, await live.text()]).toEqual([200, '{"status":"ok"}']);
    expect(await ready(address)).toEqual([200, { status: 'ok' }]);
    // The connections of fetch are kept alive: they must not hold the process.
    const stopped = performance.now();
    server.signal('SIGTERM');
    expect(await server.ended).toBe(0);
    expect(performance.now() - stopped).toBeLessThan(5_000);
    expect(server.output()).toContain('server: stopped');
    expectNoSecret(server.output());
  });

  it.each<[string, () => Record<string, string>, RegExp]>([
    ['as the owner', () => apiEnv(scratch.name, 'app_owner'), /"role" failed.*owns-schema/s],
    ['as a superuser', () => apiEnv(scratch.name, 'superuser'), /"role" failed.*superuser/s],
    [
      'without its secret',
      () => ({ ...apiEnv(scratch.name), DB_PASSWORD_FILE: '' }),
      /DB_PASSWORD_FILE is missing/,
    ],
    [
      'without the secret of the pre-login role',
      () => ({ ...apiEnv(scratch.name), DB_AUTH_PASSWORD_FILE: '' }),
      /DB_AUTH_PASSWORD_FILE is missing/,
    ],
    [
      'with the role of the tenants for signing in',
      () => ({
        ...apiEnv(scratch.name),
        ...{ DB_AUTH_USER: 'app_runtime', DB_AUTH_PASSWORD_FILE: passwordFile('app_runtime') },
      }),
      /"role" failed.*open_user_transaction/s,
    ],
    [
      'without the secret of the sessions',
      () => ({ ...apiEnv(scratch.name), AUTH_SECRET_FILE: '' }),
      /AUTH_SECRET_FILE is missing/,
    ],
    [
      'with a secret of the sessions that is not there',
      () => ({ ...apiEnv(scratch.name), AUTH_SECRET_FILE: join(directory, 'absent') }),
      /AUTH_SECRET_FILE names a file that cannot be read/,
    ],
    [
      'with a secret of the sessions that is a filler',
      () => ({ ...apiEnv(scratch.name), AUTH_SECRET_FILE: filler }),
      /AUTH_SECRET must have at least 8 different characters/,
    ],
    [
      'with a secret of the sessions that others can write',
      () => ({ ...apiEnv(scratch.name), AUTH_SECRET_FILE: open }),
      /AUTH_SECRET_FILE names a file that others than its owner can write/,
    ],
    [
      'with cookies that would travel in the clear',
      () => ({ ...apiEnv(scratch.name), AUTH_ORIGIN: 'http://app.example.test' }),
      /AUTH_ORIGIN must be https/,
    ],
    [
      'with the secret as a plain value',
      () => ({ ...apiEnv(scratch.name), DB_PASSWORD: 'x' }),
      /DB_PASSWORD must not be set/,
    ],
    [
      'without a database server',
      () => ({ ...apiEnv(scratch.name), DB_PORT: '1' }),
      /"connection" failed: ECONNREFUSED/,
    ],
    [
      'trusting every address',
      () => ({ ...apiEnv(scratch.name), HTTP_TRUSTED_PROXIES: '0.0.0.0/1,128.0.0.0/1' }),
      /HTTP_TRUSTED_PROXIES is not valid/,
    ],
    [
      'on a host name',
      () => ({ ...apiEnv(scratch.name), HTTP_HOST: 'localhost' }),
      /HTTP_HOST is not valid/,
    ],
    [
      'with a handler margin that the wait for a connection fills',
      () => ({ ...apiEnv(scratch.name), HTTP_HANDLER_MARGIN_MS: '10000' }),
      /HTTP_HANDLER_MARGIN_MS is not valid/,
    ],
  ])('does not start %s: exit code 1', async (_, env, message) => {
    const server = start(['api'], env());
    expect(await server.ended).toBe(1);
    expect(server.output()).toMatch(message);
    expect(server.output()).not.toContain('listening');
    expectNoSecret(server.output());
  });

  /** Opens the pipe for writing without waiting: that works only once somebody reads it. */
  const reader = (): number | undefined => {
    try {
      return openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENXIO') return undefined;
      throw error;
    }
  };

  it('starts beside an owner secret that it does not open', async () => {
    for (const file of [pipe, join(directory, 'absent')]) {
      const server = start(['api'], { ...apiEnv(scratch.name), DB_OWNER_PASSWORD_FILE: file });
      await server.listening();
      expect(reader()).toBeUndefined();
      server.signal('SIGTERM');
      expect(await server.ended).toBe(0);
    }
  });

  // The other way, and it cannot pass by being slow: the process must be seen to read the pipe.
  it('opens a secret of its own that is a pipe, and takes what is written there', async () => {
    const server = start(['api'], { ...apiEnv(scratch.name), DB_PASSWORD_FILE: pipe });
    const writer = await vi.waitFor(
      () => {
        const open = reader();
        if (open === undefined) throw new Error('nobody reads the pipe yet');
        return open;
      },
      { timeout: 20_000 },
    );
    expect(server.output()).toBe('');
    writeSync(writer, readFileSync(passwordFile('app_runtime')));
    closeSync(writer);
    await server.listening();
    server.signal('SIGTERM');
    expect(await server.ended).toBe(0);
  });

  it.each([
    ['SIGTERM', 'SIGINT'],
    ['SIGINT', 'SIGTERM'],
    ['SIGTERM', 'SIGTERM'],
  ] as const)('ends at once when %s is followed by %s', async (first, second) => {
    // A limit long enough that nothing but the second signal ends the process in time.
    const env = { ...apiEnv(scratch.name), HTTP_REQUEST_TIMEOUT_MS: '60000' };
    const server = start(['api'], env);
    const { port } = new URL(await server.listening());
    // A request that does not finish arriving holds the shutdown.
    const socket = connect(Number(port), '127.0.0.1');
    socket.on('error', () => undefined);
    await new Promise((done) => socket.once('connect', done));
    socket.write('GET /api/v1/health/live HTTP/1.1\r\n');
    await ready(`http://127.0.0.1:${port}`);
    server.signal(first);
    await vi.waitFor(() => {
      expect(server.output()).toContain('server: stopping');
    });
    server.signal(second);
    expect(await server.ended).toBe(1);
    socket.destroy();
  });

  const inject = ['--import', resolve(import.meta.dirname, 'server-unrelated-errors.ts')];
  it.each([
    ['rejection', 'SIGUSR2'],
    ['exception', 'SIGHUP'],
  ] as const)('ends on an unrelated unhandled %s', async (kind, signal) => {
    const server = start(['api'], apiEnv(scratch.name), inject);
    const address = await server.listening();
    expect((await ready(address))[0]).toBe(200);
    server.signal(signal);
    expect(await server.ended).toBe(1);
    // What it died of, by name and place: the message of an error is never written.
    const line = server
      .output()
      .split('\n')
      .find((text) => text.includes('"event":"uncaught"'));
    expect(line).toContain('"error":"Error"');
    expect(server.output()).toContain('server-unrelated-errors.ts:');
    expect(server.output()).not.toContain(`unrelated ${kind}`);
  });

  it('is not ready once the database is gone, and stays live', async () => {
    const own = await deployed();
    const server = start(['api'], apiEnv(own.name, 'app_runtime', 'direct'));
    const address = await server.listening();
    expect((await ready(address))[0]).toBe(200);
    await own.drop();
    const reply = await fetch(`${address}/api/v1/health/ready`);
    expect(reply.status).toBe(503);
    // The handler has run: no invitation to try again.
    expect(reply.headers.get('retry-after')).toBeNull();
    const body = (await reply.json()) as { error: object };
    expect(Object.keys(body.error).sort()).toEqual(['code', 'requestId']);
    expect((await fetch(`${address}/api/v1/health/live`)).status).toBe(200);
    expect(server.output()).not.toContain(own.name);
    // Which check failed, for who runs the process.
    expect(server.output()).toContain('"event":"not-ready"');
    expect(server.output()).toMatch(/"check":"[a-z-]+"/);
  });
});

// What the mode does: apps/server/test/set-entitlement.db.test.ts.
describe('set-entitlement', () => {
  const args = (version: string) => [
    'set-entitlement',
    '--tenant=00000000-0000-4000-8000-000000000001',
    '--module=nothing',
    '--valid-to=none',
    '--limits={}',
    `--expected-version=${version}`,
  ];

  it('ends with the code of what was refused, or 2 for a wrong option', async () => {
    const refused = await run(args('none'), migrateEnv(scratch.name));
    expectNoSecret(refused.output);
    expect(refused.output).toContain('set-entitlement failed: NOT_FOUND {"field":"module"}');
    expect(refused.code).toBe(1);

    const wrong = await run(args('first'), migrateEnv(scratch.name));
    expect(wrong.output).toContain('missing or wrong: --expected-version');
    expect(wrong.code).toBe(2);
  });
});
