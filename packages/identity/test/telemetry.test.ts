/** In a file of its own: the library reads what kind of process it is in when it is loaded. */
import type { AuthDb } from '@aibos/db/bootstrap';
import { randomBytes } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createLibrary } from '../src/better-auth/library.ts';
import { QUICK_HASHING } from './support/database.ts';

vi.hoisted(() => {
  // It never sends anything from a test, so a test would prove nothing.
  process.env['NODE_ENV'] = 'production';
  delete process.env['TEST'];
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('sends nothing anywhere, unless its own variable tells the library to', async () => {
  const sent: string[] = [];
  const first = Promise.withResolvers<undefined>();
  vi.stubGlobal('fetch', (url: string | URL | Request) => {
    sent.push(url instanceof Request ? url.url : String(url));
    first.resolve(undefined);
    return Promise.reject(new Error('no network'));
  });
  const start = async (endpoint: string) => {
    // Without somewhere to send it the library is quiet anyway.
    vi.stubEnv('BETTER_AUTH_TELEMETRY_ENDPOINT', endpoint);
    const library = createLibrary({
      // Not asked: starting reads nothing.
      db: {} as AuthDb,
      ...{ secret: randomBytes(32).toString('hex'), hashing: QUICK_HASHING },
      ...{ origin: 'https://app.example.test', secureCookies: true, absoluteSeconds: 60 },
      mayOpenSession: () => Promise.resolve(false),
    });
    const context = await library.$context;
    // Done only when an event has been sent, or thrown away.
    await context.publishTelemetry({ type: 'test', payload: {} });
  };
  await start('https://quiet.example.test');
  expect(sent).toEqual([]);
  // Why the port does not start with it (auth-port.db.test.ts): it beats what the code says.
  vi.stubEnv('BETTER_AUTH_TELEMETRY', '1');
  await start('https://loud.example.test');
  await first.promise;
  // Nor did anything of the first come late: the second began the same way after it.
  expect(new Set(sent.map((url) => new URL(url).host))).toEqual(new Set(['loud.example.test']));
}, 60_000);
