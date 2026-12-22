/** When scratch databases are refused. No database. */
import { describe, expect, it } from 'vitest';
import {
  assertScratchAllowed,
  disposedAfter,
  ScratchRefusedError,
} from '../src/test-support/index.ts';

describe('assertScratchAllowed', () => {
  it.each([
    { COMPOSE_PROJECT_NAME: 'aibos-ci' },
    { COMPOSE_PROJECT_NAME: 'other-dev', AIBOS_DB_HOST: 'localhost' },
    { COMPOSE_PROJECT_NAME: 'aibos-dev', AIBOS_DB_HOST: '::1' },
    // Without a name of its own the compose file's default applies.
    {},
  ])('allows %j', (env) => {
    expect(() => {
      assertScratchAllowed(env);
    }).not.toThrow();
  });

  it.each([
    { COMPOSE_PROJECT_NAME: 'aibos' },
    { COMPOSE_PROJECT_NAME: 'aibos-prod' },
    { COMPOSE_PROJECT_NAME: 'aibos-ci-copy' },
    { COMPOSE_PROJECT_NAME: 'aibos-dev', AIBOS_DB_HOST: 'db.example.com' },
    { COMPOSE_PROJECT_NAME: 'aibos-dev', AIBOS_DB_HOST: '10.0.0.1' },
  ])('refuses %j', (env) => {
    expect(() => {
      assertScratchAllowed(env);
    }).toThrow(ScratchRefusedError);
  });
});

describe('disposedAfter', () => {
  const fail = (message: string) => () => Promise.reject(new Error(message));

  it('keeps the original error when disposing fails too', async () => {
    await expect(disposedAfter(fail('original'), fail('drop failed'))).rejects.toThrow('original');
  });

  it('reports a failed dispose after successful work, and disposes after failed work', async () => {
    await expect(disposedAfter(() => Promise.resolve(1), fail('drop failed'))).rejects.toThrow(
      'drop failed',
    );
    let disposed = false;
    const dispose = () => {
      disposed = true;
      return Promise.resolve();
    };
    await expect(disposedAfter(fail('original'), dispose)).rejects.toThrow('original');
    expect(disposed).toBe(true);
  });
});
