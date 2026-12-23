/** In a file of its own: the library reads what kind of process it is in when it is loaded. */
import type { AuthDb } from '@aibos/db/bootstrap';
import { randomBytes } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createLibrary, LIBRARY_HASHING } from '../src/better-auth/library.ts';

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
  const fetched = vi.fn(() => Promise.reject(new Error('no network')));
  vi.stubGlobal('fetch', fetched);
  // Without somewhere to send it the library is quiet anyway.
  vi.stubEnv('BETTER_AUTH_TELEMETRY_ENDPOINT', 'https://telemetry.example.test');
  const start = () =>
    createLibrary({
      // Not asked: starting reads nothing.
      db: {} as AuthDb,
      ...{ secret: randomBytes(32).toString('hex'), hashing: LIBRARY_HASHING },
      ...{ origin: 'https://app.example.test', secureCookies: true, absoluteSeconds: 60 },
      mayOpenSession: () => Promise.resolve(false),
    }).$context;
  await start();
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(fetched).not.toHaveBeenCalled();
  // Why the port does not start with it (auth-port.db.test.ts): it beats what the code says.
  vi.stubEnv('BETTER_AUTH_TELEMETRY', '1');
  await start();
  await vi.waitFor(() => {
    expect(fetched).toHaveBeenCalled();
  });
});
