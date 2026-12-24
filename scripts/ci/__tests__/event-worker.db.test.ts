/** The worker as a process of its own: how it starts and ends, and what is left when it is killed. */
import { execFileSync, spawn } from 'node:child_process';
import {
  closeSync,
  constants,
  mkdtempSync,
  openSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { newId } from '../../../packages/contracts/src/index.ts';
import {
  createScratchDatabase,
  localConnection,
  type ScratchDb,
} from '../../../packages/db/src/test-support/index.ts';
import { root } from './helpers.ts';

type Role = 'app_runtime' | 'app_auth' | 'app_queue' | 'app_owner' | 'superuser';
type Client = Awaited<ReturnType<ScratchDb['connect']>>;

let scratch: ScratchDb;
let empty: ScratchDb;
let admin: Client;
beforeAll(async () => {
  const owners = ['platform', 'organization', 'identity', 'events'];
  scratch = await createScratchDatabase({
    migrationRoots: owners.map((name) => resolve(root, 'packages', name, 'migrations')),
  });
  empty = await createScratchDatabase();
  admin = await scratch.connect('superuser');
});
afterAll(async () => {
  await admin.end();
  await Promise.all([scratch.drop(), empty.drop()]);
});

const running = new Set<() => void>();
afterEach(() => {
  for (const kill of running) kill();
});

function start(script: string, args: string[], env: Record<string, string | undefined> = {}) {
  const child = spawn(process.execPath, [resolve(root, script), ...args], {
    env: env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
  }
  const kill = () => child.kill('SIGKILL');
  running.add(kill);
  const ended = new Promise<number | NodeJS.Signals | null>((done) => {
    child.on('close', (code, signal) => {
      running.delete(kill);
      done(code ?? signal);
    });
  });
  return {
    ended,
    output: () => output,
    signal: (signal: NodeJS.Signals) => child.kill(signal),
    said: (text: string) =>
      vi.waitFor(
        () => {
          expect(output).toContain(text);
        },
        { timeout: 20_000 },
      ),
  };
}

const passwordFile = (role: Role): string =>
  resolve(root, 'infra/compose/.secrets', `${role === 'superuser' ? 'postgres' : role}_password`);
const userOf = (role: Role) => (role === 'superuser' ? 'postgres' : role);

function workerEnv(
  { db = 'app_runtime', queue = 'app_queue' }: { db?: Role; queue?: Role } = {},
  database = scratch.name,
): Record<string, string> {
  const { host = '', port = 0 } = localConnection({ role: 'app_runtime', database });
  return {
    PATH: process.env['PATH'] ?? '',
    ...{ DB_HOST: host, DB_PORT: String(port), DB_NAME: database },
    ...{ DB_USER: userOf(db), DB_PASSWORD_FILE: passwordFile(db) },
    ...{ DB_QUEUE_USER: userOf(queue), DB_QUEUE_PASSWORD_FILE: passwordFile(queue) },
  };
}
const worker = (env: Record<string, string>) => start('apps/server/src/main.ts', ['worker'], env);

function expectNoSecret(output: string): void {
  for (const role of ['app_runtime', 'app_auth', 'app_queue', 'app_owner', 'superuser'] as const) {
    expect(output).not.toContain(readFileSync(passwordFile(role), 'utf8').trimEnd());
  }
}
const connections = async () =>
  (
    await admin.query<{ usename: string }>(
      `SELECT usename FROM pg_stat_activity
       WHERE datname = current_database() AND pid <> pg_backend_pid()`,
    )
  ).rows.length;

describe('main.ts worker', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)('starts, and stops cleanly on %s', async (signal) => {
    const server = worker(workerEnv());
    await server.said('server: working for 0 consumer(s)');
    // It stays, without a job to do.
    await new Promise((done) => setTimeout(done, 500));
    expect(await connections()).toBeGreaterThan(0);
    server.signal(signal);
    expect(await server.ended).toBe(0);
    expect(server.output()).toBe(
      'server: working for 0 consumer(s)\nserver: stopping\nserver: stopped\n',
    );
    await vi.waitFor(async () => {
      expect(await connections()).toBe(0);
    });
  });

  // Whoever has that role can be anybody who signs in, and a worker signs nobody in.
  it('knows no secret of signing in, and opens none that is named', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'worker-'));
    const pipe = join(directory, 'secret');
    execFileSync('mkfifo', [pipe]);
    const reading = (): boolean => {
      try {
        // Without waiting, this works only while somebody reads the pipe.
        closeSync(openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK));
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENXIO') return false;
        throw error;
      }
    };
    try {
      expect(Object.keys(workerEnv()).join()).not.toContain('AUTH');
      // One that opened the pipe would wait there for good, and never say that it works.
      const server = worker({
        ...workerEnv(),
        ...{ DB_AUTH_PASSWORD_FILE: pipe, AUTH_SECRET_FILE: pipe, AUTH_ORIGIN: 'no origin' },
      });
      await server.said('server: working for 0 consumer(s)');
      expect(reading()).toBe(false);
      const { rows } = await admin.query<{ role: string }>(
        `SELECT DISTINCT usename::text AS role FROM pg_stat_activity
         WHERE datname = current_database() AND pid <> pg_backend_pid() ORDER BY 1`,
      );
      expect(rows.map(({ role }) => role)).toEqual(['app_queue', 'app_runtime']);
      server.signal('SIGTERM');
      expect(await server.ended).toBe(0);
    } finally {
      unlinkSync(pipe);
      rmdirSync(directory);
    }
  });

  it.each<[string, () => Record<string, string>, RegExp]>([
    [
      'with the runtime role for the queue',
      () => workerEnv({ queue: 'app_runtime' }),
      /"role" failed.*app_runtime.*missing-function \[pgboss\.job_now\(\)\]/s,
    ],
    [
      'with the pre-login role for the queue',
      () => workerEnv({ queue: 'app_auth' }),
      /"role" failed.*app_auth.*auth-schema-privilege/s,
    ],
    [
      'with the owner for the queue',
      () => workerEnv({ queue: 'app_owner' }),
      /"role" failed.*app_owner.*owns-schema/s,
    ],
    [
      'with a superuser for the queue',
      () => workerEnv({ queue: 'superuser' }),
      /"role" failed.*superuser/s,
    ],
    [
      'with the queue role for the handlers',
      () => workerEnv({ db: 'app_queue' }),
      /"role" failed.*app_queue.*missing-function/s,
    ],
    [
      'without the secret of the queue',
      () => ({ ...workerEnv(), DB_QUEUE_PASSWORD_FILE: '' }),
      /DB_QUEUE_PASSWORD_FILE is missing/,
    ],
    [
      'without the secret of the handlers',
      () => ({ ...workerEnv(), DB_PASSWORD_FILE: '' }),
      /DB_PASSWORD_FILE is missing/,
    ],
    [
      'without a database server',
      () => ({ ...workerEnv(), DB_PORT: '1' }),
      /"connection" failed: ECONNREFUSED/,
    ],
    [
      'before the migrations',
      () => workerEnv({}, empty.name),
      /"role" failed.*missing-function \[pgboss\.job_now\(\)\]/s,
    ],
  ])('does not start %s: exit code 1', async (_, env, message) => {
    const server = worker(env());
    expect(await server.ended).toBe(1);
    expect(server.output()).toMatch(message);
    expect(server.output()).not.toContain('working');
    expectNoSecret(server.output());
  });
});

describe('a worker that is killed', () => {
  const NAME = 'sample.crashing';
  const TYPE = 'sample.node.noted';
  const tenantId = newId();
  beforeAll(async () => {
    await admin.query(
      `INSERT INTO app.tenant (id, slug, name, locale, base_currency)
       VALUES ('${tenantId}', 'crash', 'Crash', 'tr', 'TRY');
       SELECT app.create_event_consumer('${NAME}', '${TYPE}')`,
    );
  });
  const effects = async (nodeId: string) =>
    (await admin.query(`SELECT FROM app.org_node WHERE name LIKE $1`, [`effect ${nodeId} %`])).rows
      .length;

  it.each([
    ['in the handler, after its effect: nothing is left of it', 'in-the-handler', 0],
    ['after the commit, before the queue knows: the effect stays', 'before-settling', 1],
  ])('%s; the next worker leaves one effect', async (_, where, left) => {
    const nodeId = newId();
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO pgboss.job (name, data, retry_limit, retry_delay, dead_letter)
       SELECT name, $2::jsonb, retry_limit, 0, dead_letter FROM pgboss.queue WHERE name = $1
       RETURNING id`,
      [
        NAME,
        JSON.stringify({
          ...{ eventId: newId(), type: TYPE, version: 1, tenantId, requestId: newId() },
          actor: { type: 'system', name: 'tenant-provisioning' },
          ...{ occurredAt: new Date().toISOString(), payload: { nodeId } },
        }),
      ],
    );
    const job = async () =>
      (
        await admin.query<{ state: string; retry_count: number }>(
          'SELECT state::text, retry_count FROM pgboss.job WHERE id = $1',
          [rows[0]?.id],
        )
      ).rows[0];
    /** When a worker last went through the queue for jobs past their lease. */
    const lastLook = async () =>
      (
        await admin.query<{ at: number }>(
          `SELECT coalesce(extract(epoch FROM monitor_on), 0)::float8 AS at
           FROM pgboss.queue WHERE name = $1`,
          [NAME],
        )
      ).rows[0]?.at ?? 0;
    const script = 'packages/events/test/support/worker-process.ts';
    const killed = start(script, [scratch.name, NAME, where], process.env);
    await killed.said('reached');
    killed.signal('SIGKILL');
    expect(await killed.ended).toBe('SIGKILL');
    await vi.waitFor(async () => {
      expect(await connections()).toBe(0);
    });
    expect(await effects(nodeId)).toBe(left);
    // Nobody has told the queue: the job is still leased to the dead worker.
    expect(await job()).toEqual({ state: 'active', retry_count: 0 });

    // The dead worker's last look at the queue; every later one is the next worker's.
    let seen = await lastLook();
    const next = start(script, [scratch.name, NAME, 'nowhere'], process.env);
    // Each look takes back what is past its lease, a second or more after the one before. At the
    // third, two have run to their end, the later one more than a second after the job was taken.
    for (let look = 0; look < 3; look += 1) {
      await vi.waitFor(
        async () => {
          const now = await lastLook();
          expect(now).toBeGreaterThan(seen);
          seen = now;
        },
        { timeout: 30_000 },
      );
    }
    expect(await job()).toEqual({ state: 'active', retry_count: 0 });
    // The lease is over.
    await admin.query(`UPDATE pgboss.job SET started_on = now() - interval '1 hour'
                       WHERE state = 'active'`);
    await vi.waitFor(
      async () => {
        expect(await job()).toEqual({ state: 'completed', retry_count: 1 });
      },
      { timeout: 20_000 },
    );
    expect(await effects(nodeId)).toBe(1);
    next.signal('SIGKILL');
    await next.ended;
  });
});
