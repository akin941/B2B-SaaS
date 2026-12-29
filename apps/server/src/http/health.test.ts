import { newId } from '@aibos/contracts';
import type { Db } from '@aibos/db';
import { DbCheckError } from '@aibos/db/bootstrap';
import { describe, expect, it, vi } from 'vitest';
import { healthRoutes } from './health.ts';
import type { Log, LogEntry } from '../logging.ts';
import { buildServer } from './server.ts';

function serving(ping: () => Promise<void>, timeoutMs?: number, log: Log = () => undefined) {
  const none = () => Promise.resolve(null);
  return buildServer({
    routes: healthRoutes({ ping, log, ...(timeoutMs !== undefined && { timeoutMs }) }),
    ports: {
      sessions: { resolve: none },
      tenants: { resolve: none },
      limited: () => Promise.resolve(),
      policy: {
        assertServes: () => undefined,
        authorize: () => Promise.resolve({ allowed: false, reason: newId() }),
      },
      db: {} as Db,
      log,
    },
    config: {
      bodyLimitBytes: 100,
      maxJsonDepth: 2,
      headersTimeoutMs: 1_000,
      requestTimeoutMs: 1_000,
      portTimeoutMs: 1_000,
      transactionTimeoutMs: 1_000,
      handlerMarginMs: 15_000,
      trustedProxies: [],
      allowedOrigins: ['https://app.example.test'],
      requestsPerMinute: 100_000,
      denialsPerMinute: 100_000,
    },
  });
}

const get = async (app: ReturnType<typeof serving>, name: 'live' | 'ready') => {
  const reply = await app.inject({ url: `/api/v1/health/${name}` });
  return [reply.statusCode, reply.json<object>()];
};
const OK = [200, { status: 'ok' }];
const NOT_READY = [503, { error: expect.objectContaining({ code: 'UNAVAILABLE' }) as object }];

describe('health', () => {
  it('is ready when the database answers', async () => {
    const app = serving(() => Promise.resolve());
    expect(await get(app, 'ready')).toEqual(OK);
  });

  it('is live, and not ready, when the database does not, and says no more', async () => {
    const app = serving(() => Promise.reject(new Error('canary-host')));
    expect(await get(app, 'live')).toEqual(OK);
    const answer = await get(app, 'ready');
    expect(answer).toEqual(NOT_READY);
    expect(JSON.stringify(answer)).not.toContain('canary');
  });

  it('logs which check failed and the kind of error, and no message', async () => {
    const logs: LogEntry[] = [];
    const failed = new DbCheckError('role', 'canary-bypassrls');
    const app = serving(
      () => Promise.reject(failed),
      undefined,
      (entry) => logs.push(entry),
    );
    expect(await get(app, 'ready')).toEqual(NOT_READY);
    expect(logs[0]).toMatchObject({ event: 'not-ready', check: 'role', error: 'DbCheckError' });
    expect(JSON.stringify(logs)).not.toContain('canary');
  });

  it('is not ready, and says nothing more, when the log throws too', async () => {
    const app = serving(
      () => Promise.reject(new Error('canary')),
      undefined,
      () => {
        throw new Error('canary-log');
      },
    );
    const answer = await get(app, 'ready');
    expect(answer).toEqual(NOT_READY);
  });

  it('is not ready when the database takes too long', async () => {
    const app = serving(() => new Promise(() => undefined), 50);
    expect(await get(app, 'ready')).toEqual(NOT_READY);
  });

  it('asks again after a check that never ended', async () => {
    let calls = 0;
    const app = serving(
      () => (calls++ === 0 ? new Promise(() => undefined) : Promise.resolve()),
      50,
    );
    expect(await get(app, 'ready')).toEqual(NOT_READY);
    expect(await get(app, 'ready')).toEqual(OK);
  });

  it('asks the database once for all who ask at the same time', async () => {
    const release = Promise.withResolvers<undefined>();
    const ping = vi.fn(() => release.promise);
    const app = serving(ping);
    const asked = Array.from({ length: 20 }, () => get(app, 'ready'));
    await vi.waitFor(() => {
      expect(ping).toHaveBeenCalled();
    });
    release.resolve(undefined);
    expect(await Promise.all(asked)).toEqual(asked.map(() => OK));
    expect(ping).toHaveBeenCalledTimes(1);
    await get(app, 'ready');
    expect(ping).toHaveBeenCalledTimes(2);
  });
});
