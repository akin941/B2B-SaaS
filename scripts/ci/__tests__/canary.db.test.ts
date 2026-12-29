/**
 * Nothing that a caller or the database puts into a request reaches what the server writes (T6):
 * a canary and secret-shaped strings in body, header, cookie, query, path, a unique violation, a
 * thrown error, a rejected promise and an uncaught exception. All output of the process is
 * captured. The red control runs the same with the redaction replaced by a pass-through.
 */
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createScratchDatabase,
  localConnection,
  type ScratchDb,
} from '../../../packages/db/src/test-support/index.ts';
import { root } from './helpers.ts';

const script = resolve(root, 'apps/server/test/canary-server.ts');
const main = resolve(root, 'apps/server/src/main.ts');
const tenantId = randomUUID();
const userId = randomUUID();

let scratch: ScratchDb;
/** `api` mode asks for the secret of the sessions; made now, in a directory of this run's own. */
const directory = mkdtempSync(join(tmpdir(), 'canary-'));
const authSecret = join(directory, 'auth-secret');
writeFileSync(authSecret, randomBytes(32).toString('hex'), { mode: 0o600 });

beforeAll(async () => {
  scratch = await createScratchDatabase();
  // Every real migration, as a deployment runs them.
  const target = { role: 'app_owner', database: scratch.name, via: 'direct' } as const;
  const { host = '', port = 0 } = localConnection(target);
  const env = {
    PATH: process.env['PATH'] ?? '',
    ...{ DB_HOST: host, DB_PORT: String(port), DB_NAME: scratch.name },
    DB_OWNER_PASSWORD_FILE: resolve(root, 'infra/compose/.secrets/app_owner_password'),
  };
  for (const mode of ['migrate', 'sync-catalogue']) {
    const step = spawn(process.execPath, [main, mode], { env, stdio: 'ignore' });
    expect(await new Promise((done) => step.on('close', done))).toBe(0);
  }
  const superuser = await scratch.connect('superuser');
  await superuser.query(
    `INSERT INTO app.tenant (id, slug, name, locale, base_currency)
     VALUES ($1, 'canary', 'T', 'en', 'EUR')`,
    [tenantId],
  );
  await superuser.end();
});

afterAll(async () => {
  await scratch.drop();
  rmSync(directory, { recursive: true, force: true });
});

const random = () => randomBytes(24).toString('base64url').replaceAll(/[-_]/g, 'x');

/** One word per way in, and secret shapes made now. */
function planted() {
  const word = (place: string) => `canary${place}${randomBytes(8).toString('hex')}`;
  return {
    body: word('body'),
    header: word('header'),
    cookie: word('cookie'),
    query: word('query'),
    path: word('path'),
    unique: word('unique'),
    cast: word('cast'),
    thrown: word('thrown'),
    reject: word('reject'),
    throw: word('throw'),
    unknownPath: word('unknown'),
    badUrl: word('badurl'),
    badJson: word('badjson'),
    denied: word('denied'),
    anthropic: `sk-ant-${random()}`,
    github: `ghp_${random()}${random()}`.slice(0, 40),
    jwt: ['eyJ', 'eyJ', ''].map((start) => `${start}${random()}`).join('.'),
  };
}
type Planted = ReturnType<typeof planted>;

async function start(env: Record<string, string>) {
  const target = { role: 'app_runtime', database: scratch.name, via: 'pooler' } as const;
  const { host = '', port = 0 } = localConnection(target);
  const child = spawn(process.execPath, [script], {
    env: {
      PATH: process.env['PATH'] ?? '',
      ...{ DB_HOST: host, DB_PORT: String(port), DB_NAME: scratch.name, DB_USER: 'app_runtime' },
      DB_PASSWORD_FILE: resolve(root, 'infra/compose/.secrets/app_runtime_password'),
      DB_AUTH_PASSWORD_FILE: resolve(root, 'infra/compose/.secrets/app_auth_password'),
      ...{ HTTP_PORT: '0', CANARY_TENANT: tenantId, CANARY_USER: userId },
      ...{ AUTH_SECRET_FILE: authSecret, AUTH_ORIGIN: 'https://app.example.test' },
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const listening = Promise.withResolvers<string>();
  const read = (chunk: Buffer) => {
    output += chunk.toString();
    const found = /listening on port (\d+)/.exec(output)?.[1];
    if (found) listening.resolve(`http://127.0.0.1:${found}`);
  };
  child.stdout.on('data', read);
  child.stderr.on('data', read);
  const ended = new Promise<number | null>((done) => {
    child.on('close', (code) => {
      done(code);
      listening.reject(new Error(`ended before it listened: ${output}`));
    });
  });
  return {
    address: await listening.promise,
    ended,
    output: () => output,
    kill: () => child.kill('SIGKILL'),
  };
}

async function send(address: string, path: string, body: string, headers = {}) {
  const reply = await fetch(`${address}${path}`, {
    method: 'POST',
    headers: {
      ...{ 'content-type': 'application/json', origin: 'https://app.example.test' },
      ...headers,
    },
    body,
  });
  return reply.status;
}
const json = (text: string) => JSON.stringify({ text });

/** Every way in that leaves the process running; the statuses, in order. */
async function requests(address: string, p: Planted) {
  const secrets = `${p.anthropic} ${p.github} ${p.jwt}`;
  const headers = {
    'x-canary': `${p.header} ${secrets}`,
    cookie: `session=${p.cookie}; token=${p.jwt}`,
    authorization: `Bearer ${p.github}`,
  };
  const q = `?q=${p.query}-${p.anthropic}`;
  return [
    await send(address, `/api/v1/canary/${p.path}${q}`, json(`${p.body} ${secrets}`), headers),
    await send(address, `/api/v1/fail/unique`, json(p.unique)),
    await send(address, `/api/v1/fail/cast`, json(p.cast)),
    await send(address, `/api/v1/fail/thrown`, json(p.thrown)),
    await send(address, `/api/v1/fail/named`, json(p.github)),
    await send(address, `/api/v1/fail/named`, json(p.anthropic)),
    await send(address, `/api/v1/denied`, json(p.denied), headers),
    await send(address, `/api/v1/${p.unknownPath}?q=${p.anthropic}`, json(p.body)),
    await send(address, `/api/v1/canary/%zz${p.badUrl}`, json(p.body)),
    await send(address, `/api/v1/denied`, `{"text": ${p.badJson}`),
  ];
}
const STATUSES = [200, 500, 500, 500, 500, 500, 403, 404, 400, 403];

/** Both ways a process can die of what nobody handles, each with a process of its own. */
async function run(env: Record<string, string>) {
  const p = planted();
  let output = '';
  const ends: (number | null)[] = [];
  for (const kind of ['reject', 'throw'] as const) {
    const server = await start(env);
    try {
      if (kind === 'reject') expect(await requests(server.address, p)).toEqual(STATUSES);
      // The answer may or may not get out before the process ends.
      await send(server.address, `/api/v1/fail/${kind}`, json(p[kind])).catch(() => undefined);
      ends.push(await server.ended);
    } finally {
      server.kill();
    }
    output += server.output();
  }
  return { p, output, ends };
}

/** The request lines of a route. */
const linesOf = (output: string) =>
  output
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe('what the server writes', () => {
  it('holds none of what was planted, and still says who, what and how it ended', async () => {
    const { p, output, ends } = await run({});
    expect(ends).toEqual([1, 1]);
    for (const [place, value] of Object.entries(p)) expect(output, place).not.toContain(value);

    const lines = linesOf(output);
    const request = (route: string, status: number) =>
      lines.find((l) => l['event'] === 'request' && l['route'] === route && l['status'] === status);
    const who = { tenantId, actorType: 'human', actorId: userId };
    for (const [route, status, level] of [
      ['canary.echo.create', 200, 'info'],
      ['canary.denied.create', 403, 'warn'],
      ['canary.fail.create', 500, 'error'],
    ] as const) {
      const line = request(route, status);
      expect(line, route).toMatchObject({ ...who, method: 'POST', level });
      expect(line?.['requestId']).toMatch(/^[0-9a-f-]{36}$/);
      expect(line?.['durationMs']).toEqual(expect.any(Number));
    }
    // What failed, without what it said.
    for (const sqlstate of ['23505', '22P02']) {
      expect(lines).toContainEqual(expect.objectContaining({ event: 'request-failed', sqlstate }));
    }
    // One of the rejected promise, one of the exception.
    const uncaught = lines.filter((l) => l['event'] === 'uncaught');
    expect(uncaught).toHaveLength(2);
    for (const line of uncaught) {
      expect(line).toMatchObject({ level: 'error', error: 'Error' });
      expect(JSON.stringify(line['at'])).toContain('canary-server.ts:');
    }
    // The careless entries are there, emptied.
    expect(
      lines.filter((l) => l['event'] === 'careless' && l['dropped'] !== undefined),
    ).not.toEqual([]);
  });

  // Red control: the same requests, and the output does hold what was planted.
  it('holds every one of them once the redaction is a pass-through', async () => {
    const { p, output, ends } = await run({ CANARY_PASSTHROUGH: '1' });
    expect(ends).toEqual([1, 1]);
    // Refused before any of our code sees them: nothing could hand them to the log.
    const never = ['unknownPath', 'badUrl', 'badJson', 'denied'];
    const found = Object.entries(p).filter(([, value]) => output.includes(value));
    expect(found.map(([place]) => place)).toEqual(
      Object.keys(p).filter((place) => !never.includes(place)),
    );
  });
});
