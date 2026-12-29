/** What signing in needs from the environment; the process that has the port spreads it in its own. */
import { secret, type Secret } from '@aibos/config';
import { z } from 'zod';
import type { HashLimits } from './hash-slots.ts';

export interface AuthSettings extends HashLimits {
  /** Signs the cookies. */
  readonly secret: Secret;
  /** Where the browser sees the product: `https://…`. */
  readonly origin: string;
  /** Development only: `http://` on a loopback address, with a cookie that is not `Secure`. */
  readonly allowInsecureLoopback: boolean;
  readonly idleTimeoutMs: number;
  readonly absoluteTimeoutMs: number;
}

/** Names what is wrong, never a value. */
export class AuthConfigError extends Error {
  override readonly name = 'AuthConfigError';
}

const integer = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
const MONTH_IN_MINUTES = 60 * 24 * 30;
/** libuv has four threads unless told otherwise, and each hash takes one and 128 MiB. */
const MAX_PARALLEL_HASHES = 64;
const MAX_HASH_WAIT_MS = 30_000;

export const AuthEnv = {
  /** From the file named by `AUTH_SECRET_FILE`. A new one ends every session. */
  AUTH_SECRET: secret(),
  AUTH_ORIGIN: z.url({ protocol: /^https?$/ }),
  AUTH_ALLOW_INSECURE_LOOPBACK: z.stringbool({ truthy: ['true'], falsy: ['false'] }).default(false),
  AUTH_SESSION_IDLE_MINUTES: integer(1, MONTH_IN_MINUTES).default(12 * 60),
  AUTH_SESSION_ABSOLUTE_MINUTES: integer(1, MONTH_IN_MINUTES).default(7 * 24 * 60),
  AUTH_MAX_PARALLEL_HASHES: integer(1, MAX_PARALLEL_HASHES).default(2),
  AUTH_HASH_WAIT_MS: integer(0, MAX_HASH_WAIT_MS).default(3_000),
};

const MINUTE_MS = 60_000;

/**
 * For a process to call before it opens anything.
 * @throws AuthConfigError
 */
export function authSettings(env: {
  readonly AUTH_SECRET: Secret;
  readonly AUTH_ORIGIN: string;
  readonly AUTH_ALLOW_INSECURE_LOOPBACK: boolean;
  readonly AUTH_SESSION_IDLE_MINUTES: number;
  readonly AUTH_SESSION_ABSOLUTE_MINUTES: number;
  readonly AUTH_MAX_PARALLEL_HASHES: number;
  readonly AUTH_HASH_WAIT_MS: number;
}): AuthSettings {
  const settings = {
    secret: env.AUTH_SECRET,
    origin: env.AUTH_ORIGIN,
    allowInsecureLoopback: env.AUTH_ALLOW_INSECURE_LOOPBACK,
    idleTimeoutMs: env.AUTH_SESSION_IDLE_MINUTES * MINUTE_MS,
    absoluteTimeoutMs: env.AUTH_SESSION_ABSOLUTE_MINUTES * MINUTE_MS,
    maxParallelHashes: env.AUTH_MAX_PARALLEL_HASHES,
    hashWaitMs: env.AUTH_HASH_WAIT_MS,
  };
  checkAuthSettings(settings);
  return settings;
}

const MIN_SECRET_LENGTH = 32;
/**
 * A placeholder repeats a few characters. The least that is made at random, 32 hexadecimal digits,
 * has fourteen different ones on average, and fewer than eight practically never. It is no measure
 * of how hard to guess a secret is: that comes from generating it (scripts/dev/gen-dev-secrets).
 */
const MIN_DISTINCT_CHARACTERS = 8;
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

/** Whether the cookie is `Secure`; anything but a plain origin is refused. */
function secureCookies({ origin, allowInsecureLoopback }: AuthSettings): boolean {
  const url = URL.canParse(origin) ? new URL(origin) : undefined;
  if (url?.origin !== origin) throw new AuthConfigError('AUTH_ORIGIN is not a plain origin');
  if (url.protocol === 'https:') return true;
  if (url.protocol === 'http:' && allowInsecureLoopback && LOOPBACK.includes(url.hostname)) {
    return false;
  }
  throw new AuthConfigError('AUTH_ORIGIN must be https');
}

/** @throws AuthConfigError */
export function checkAuthSettings(settings: AuthSettings): { readonly secureCookies: boolean } {
  const value = settings.secret.reveal();
  if (value.length < MIN_SECRET_LENGTH) {
    throw new AuthConfigError(
      `AUTH_SECRET must have at least ${String(MIN_SECRET_LENGTH)} characters`,
    );
  }
  if (new Set(value).size < MIN_DISTINCT_CHARACTERS) {
    throw new AuthConfigError(
      `AUTH_SECRET must have at least ${String(MIN_DISTINCT_CHARACTERS)} different characters`,
    );
  }
  const { idleTimeoutMs, absoluteTimeoutMs, maxParallelHashes, hashWaitMs } = settings;
  const whole = [idleTimeoutMs, absoluteTimeoutMs].every((ms) => Number.isInteger(ms));
  if (!whole || idleTimeoutMs < 1000 || absoluteTimeoutMs < idleTimeoutMs) {
    throw new AuthConfigError(
      'AUTH_SESSION_IDLE_MINUTES is above AUTH_SESSION_ABSOLUTE_MINUTES, or one is no time',
    );
  }
  const within = (value: number, min: number, max: number) =>
    Number.isInteger(value) && value >= min && value <= max;
  if (
    !within(maxParallelHashes, 1, MAX_PARALLEL_HASHES) ||
    !within(hashWaitMs, 0, MAX_HASH_WAIT_MS)
  ) {
    throw new AuthConfigError('AUTH_MAX_PARALLEL_HASHES or AUTH_HASH_WAIT_MS is out of range');
  }
  // The library reads these itself: one switches telemetry on, one replaces the secret, whatever
  // it was told in code.
  const foreign = Object.keys(process.env).filter((name) => name.startsWith('BETTER_AUTH_'));
  if (foreign.length > 0) {
    throw new AuthConfigError(`Must not be set in the environment: ${foreign.sort().join(', ')}`);
  }
  return { secureCookies: secureCookies(settings) };
}
