import { loadConfig } from '@aibos/config';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuthEnv, authSettings } from '../src/index.ts';

const directory = mkdtempSync(join(tmpdir(), 'auth-config-'));
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});
const file = join(directory, 'secret');
const value = randomBytes(32).toString('hex');
writeFileSync(file, `${value}\n`);

const good = { AUTH_SECRET_FILE: file, AUTH_ORIGIN: 'https://app.example.test' };
const load = (env: Record<string, string>) => authSettings(loadConfig(z.object(AuthEnv), env));

describe('what signing in reads from the environment', () => {
  it('has the limits of a session, and the secret from its file', () => {
    const { secret, ...rest } = load(good);
    expect(secret.reveal()).toBe(value);
    expect(rest).toEqual({
      origin: 'https://app.example.test',
      allowInsecureLoopback: false,
      idleTimeoutMs: 12 * 60 * 60_000,
      absoluteTimeoutMs: 7 * 24 * 60 * 60_000,
      maxParallelHashes: 2,
      hashWaitMs: 3_000,
    });
    const changed = load({
      ...good,
      AUTH_ALLOW_INSECURE_LOOPBACK: 'true',
      AUTH_SESSION_IDLE_MINUTES: '1',
      AUTH_SESSION_ABSOLUTE_MINUTES: '2',
    });
    expect(changed).toMatchObject({
      ...{ allowInsecureLoopback: true, idleTimeoutMs: 60_000, absoluteTimeoutMs: 120_000 },
    });
  });

  it.each([
    [{ AUTH_SECRET_FILE: '' }, 'AUTH_SECRET_FILE is missing'],
    [{ AUTH_SECRET_FILE: join(directory, 'gone') }, 'AUTH_SECRET_FILE names a file that cannot'],
    [{ AUTH_ORIGIN: '' }, 'AUTH_ORIGIN is missing'],
    [{ AUTH_ORIGIN: 'app.example.test' }, 'AUTH_ORIGIN is not valid'],
    [{ AUTH_ALLOW_INSECURE_LOOPBACK: 'yes' }, 'AUTH_ALLOW_INSECURE_LOOPBACK is not valid'],
    [{ AUTH_ORIGIN: 'http://app.example.test' }, 'AUTH_ORIGIN must be https'],
    [{ AUTH_ORIGIN: 'https://app.example.test/x' }, 'AUTH_ORIGIN is not a plain origin'],
    [{ AUTH_SESSION_ABSOLUTE_MINUTES: '5' }, 'AUTH_SESSION_IDLE_MINUTES is above'],
    [{ AUTH_MAX_PARALLEL_HASHES: '0' }, 'AUTH_MAX_PARALLEL_HASHES is not valid'],
    [{ AUTH_HASH_WAIT_MS: '60000' }, 'AUTH_HASH_WAIT_MS is not valid'],
    [{ AUTH_SESSION_IDLE_MINUTES: '0' }, 'AUTH_SESSION_IDLE_MINUTES is not valid'],
  ])('refuses %j', (change, message) => {
    expect(() => load({ ...good, ...change })).toThrow(message);
  });
});
