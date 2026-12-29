/** Database-free: the checks against servers and poolers that the Compose project does not have. */
import { describe, expect, it, vi } from 'vitest';
import {
  CHECK_MESSAGES,
  checkConnection,
  connectionFailure,
  DbCheckError,
  probeSessionIsolation,
  type ProbeClient,
} from '../src/gate/checks.ts';
import { Secret } from '@aibos/config';
import { commitRefused } from '../src/gate/transaction.ts';
import {
  createDb,
  DbConfigError,
  longestAttemptMs,
  type DbConfig,
} from '../src/bootstrap/index.ts';

async function failure(work: Promise<unknown>): Promise<string> {
  const error: unknown = await work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (error === undefined) return 'passed';
  if (!(error instanceof DbCheckError)) throw new Error('not a failed check', { cause: error });
  return error.check;
}

describe('a connection', () => {
  const good = { version: 180000, tenant: null, actor: null, person: null };
  const check = (state: object | undefined) =>
    failure(
      checkConnection(
        {
          query: (text) =>
            Promise.resolve({
              rows: text.includes('server_version_num')
                ? state
                  ? [state]
                  : []
                : [{ current_role: 'r', property: null, role: null, detail: null }],
            }),
        },
        [],
        [],
        [],
      ),
    );

  it.each<[string, object | undefined, string]>([
    ['PostgreSQL 18, nothing set', good, 'passed'],
    ['an emptied setting', { ...good, tenant: '', actor: '', person: '' }, 'passed'],
    ['PostgreSQL 17', { ...good, version: 179999 }, 'server-version'],
    ['no version', { ...good, version: null }, 'server-version'],
    ['no answer', undefined, 'server-version'],
    ['a tenant', { ...good, tenant: 'x' }, 'tenant-setting'],
    ['an actor', { ...good, actor: 'x' }, 'tenant-setting'],
    ['a user', { ...good, person: 'x' }, 'tenant-setting'],
  ])('with %s', async (_, state, expected) => {
    expect(await check(state)).toBe(expected);
  });

  // `longestAttemptMs` waits for each of them, and a lease is longer than that.
  it('is checked with as many messages as are counted', async () => {
    const query = vi.fn((text: string) =>
      Promise.resolve({
        rows: [
          text.includes('server_version_num')
            ? good
            : { current_role: 'r', property: null, role: null, detail: null },
        ],
      }),
    );
    await checkConnection({ query }, [], [], []);
    expect(query).toHaveBeenCalledTimes(CHECK_MESSAGES);
  });

  it('that fails is reported by its code alone', () => {
    const text = 'connect ECONNREFUSED 10.0.0.1:5432 for user someone';
    const known = connectionFailure(Object.assign(new Error(text), { code: 'ECONNREFUSED' }));
    expect(known.message).toBe('Database check "connection" failed: ECONNREFUSED');
    expect(known.cause).toBeUndefined();
    expect(connectionFailure(new Error(text)).message).not.toContain('10.0.0.1');
  });
});

describe('a COMMIT that fails', () => {
  it.each<[string, unknown, boolean]>([
    ['an error of the server', { severity: 'ERROR', code: '23505' }, true],
    ['a cancelled one', { severity: 'ERROR', code: '57014' }, true],
    // The backend can be ended after the commit was written.
    ['the end of the session', { severity: 'FATAL', code: '57P01' }, false],
    ['the limit for the transaction', { severity: 'FATAL', code: '25P04' }, false],
    ['a crash', { severity: 'PANIC', code: 'XX000' }, false],
    [
      'resolution unknown, in the words of the standard',
      { severity: 'ERROR', code: '08007' },
      false,
    ],
    ['a broken socket', Object.assign(new Error('read'), { code: 'ECONNRESET' }), false],
    ['a closed connection', new Error('Connection terminated unexpectedly'), false],
    ['nothing', undefined, false],
  ])('was refused, or nobody knows: %s', (_, error, refused) => {
    expect(commitRefused(error)).toBe(refused);
  });
});

describe('the session probe', () => {
  /** Server connections, and which of them serves a client's next statement. */
  function pooler(options: {
    /** By client and statement number. */
    serve: (client: number, statement: number) => number;
    resets: boolean;
    /** What the login names as the backend. */
    named?: (client: number) => number;
  }) {
    const servers = new Map<number, string>();
    let clients = 0;
    let ended = 0;
    const connect = (): Promise<ProbeClient> => {
      const client = clients++;
      let statement = 0;
      return Promise.resolve({
        processID: options.named?.(client) ?? 9999,
        query: (text: string) => {
          const pid = options.serve(client, statement++);
          const mark = /SET app\.start_up_probe = '([^']+)'/.exec(text)?.[1];
          if (mark !== undefined) servers.set(pid, mark);
          const value = servers.get(pid) ?? null;
          if (options.resets) servers.set(pid, '');
          const answer = { rows: [{ pid, value }] };
          return Promise.resolve(mark === undefined ? answer : [{ rows: [] }, answer]);
        },
        end: () => {
          ended++;
          return Promise.resolve();
        },
      });
    };
    return { connect, open: () => clients - ended };
  }
  const own = (client: number) => client + 1;

  it.each<[string, Parameters<typeof pooler>[0], string]>([
    ['one server connection that is reset', { serve: () => 1, resets: true }, 'passed'],
    ['one that is not', { serve: () => 1, resets: false }, 'session-isolation'],
    ['no pooler', { serve: own, resets: false, named: own }, 'passed'],
    [
      'connections shared only now and then, and reset',
      { serve: (c, n) => (n < 20 ? own(c) : 7), resets: true },
      'passed',
    ],
    [
      'connections shared only now and then, and not reset',
      { serve: (c, n) => (n < 20 ? own(c) : 7), resets: false },
      'session-isolation',
    ],
    [
      'a pooler that keeps the clients apart: nothing was proven',
      { serve: own, resets: false },
      'session-isolation',
    ],
    [
      'a pooler that names a backend and then uses another',
      { serve: (c, n) => own(c) + 2 * (n % 2), resets: false, named: own },
      'session-isolation',
    ],
  ])('with %s', async (_, options, expected) => {
    const { connect, open } = pooler(options);
    expect(await failure(probeSessionIsolation(connect))).toBe(expected);
    expect(open()).toBe(0);
  });

  it('closes the first client when the second cannot connect', async () => {
    const { connect, open } = pooler({ serve: () => 1, resets: true });
    let calls = 0;
    const failing = () => (calls++ === 0 ? connect() : Promise.reject(new Error('gone')));
    expect(await failure(probeSessionIsolation(failing))).toBe('connection');
    expect(open()).toBe(0);
  });
});

describe('the config', () => {
  const good = { host: 'h', port: 1, database: 'd', user: 'u', password: new Secret('p') };

  it.each<[keyof DbConfig, unknown]>([
    ['host', ''],
    ['port', 0],
    ['port', Number.NaN],
    ['port', '5432'],
    ['database', ''],
    ['user', undefined],
    ['password', 'plain text'],
    ['poolSize', 0],
    ['poolSize', 1000],
    // Each would be a way to switch the repeated role check off.
    ['recheckIntervalMs', 0],
    ['recheckIntervalMs', -1],
    ['recheckIntervalMs', Number.NaN],
    ['recheckIntervalMs', Number.POSITIVE_INFINITY],
    ['recheckIntervalMs', 300_001],
    ['statementTimeoutMs', 0],
    ['statementTimeoutMs', 300_001],
    ['statementTimeoutMs', Number.NaN],
    ['idleInTransactionTimeoutMs', 0],
    ['idleInTransactionTimeoutMs', -1],
    ['idleInTransactionTimeoutMs', 60_001],
    ['transactionTimeoutMs', 0],
    ['transactionTimeoutMs', 600_001],
    ['transactionTimeoutMs', Number.POSITIVE_INFINITY],
    ['answerTimeoutMs', 0],
    ['answerTimeoutMs', 99],
    ['answerTimeoutMs', 30_001],
    ['answerTimeoutMs', Number.NaN],
    ['answerTimeoutMs', Number.POSITIVE_INFINITY],
  ])('refuses the %s %j without repeating it', async (name, value) => {
    await expect(createDb({ ...good, [name]: value })).rejects.toThrow(
      new DbConfigError(`Invalid database config: ${name}`),
    );
  });

  it.each(['PGOPTIONS', 'PGREPLICATION', 'PGBINARY'])(
    'refuses %s in the environment, which the driver would follow',
    async (name) => {
      vi.stubEnv(name, 'typed-by-someone');
      try {
        await expect(createDb(good)).rejects.toThrow(
          new DbConfigError(`Must not be set in the environment: ${name}`),
        );
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
});

it('one attempt takes at most the limits of the gate added up', () => {
  // A connection 10, its check 20, BEGIN and the opener 10, the transaction 60, two answers 10.
  expect(longestAttemptMs({ transactionTimeoutMs: 60_000, answerTimeoutMs: 5_000 })).toBe(110_000);
});
