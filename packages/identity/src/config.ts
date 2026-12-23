/** What signing in needs from the environment; the process that has the port spreads it in its own. */
import { secret } from '@aibos/config';
import type { Secret } from '@aibos/config';
import { z } from 'zod';

export interface AuthSettings {
  /** Signs the cookies. At least 32 characters. */
  readonly secret: Secret;
  /** Where the browser sees the product: `https://…`. */
  readonly origin: string;
  /** Development only: `http://` on a loopback address, with a cookie that is not `Secure`. */
  readonly allowInsecureLoopback: boolean;
  readonly idleTimeoutMs: number;
  readonly absoluteTimeoutMs: number;
}

const minutes = (fallback: number) =>
  z.coerce
    .number()
    .int()
    .min(1)
    .max(60 * 24 * 30)
    .default(fallback);

export const AuthEnv = {
  /** From the file named by `AUTH_SECRET_FILE`. A new one ends every session. */
  AUTH_SECRET: secret(),
  AUTH_ORIGIN: z.url({ protocol: /^https?$/ }),
  AUTH_ALLOW_INSECURE_LOOPBACK: z.stringbool({ truthy: ['true'], falsy: ['false'] }).default(false),
  AUTH_SESSION_IDLE_MINUTES: minutes(12 * 60),
  AUTH_SESSION_ABSOLUTE_MINUTES: minutes(7 * 24 * 60),
};

const MINUTE_MS = 60_000;

export const authSettings = (env: {
  readonly AUTH_SECRET: Secret;
  readonly AUTH_ORIGIN: string;
  readonly AUTH_ALLOW_INSECURE_LOOPBACK: boolean;
  readonly AUTH_SESSION_IDLE_MINUTES: number;
  readonly AUTH_SESSION_ABSOLUTE_MINUTES: number;
}): AuthSettings => ({
  secret: env.AUTH_SECRET,
  origin: env.AUTH_ORIGIN,
  allowInsecureLoopback: env.AUTH_ALLOW_INSECURE_LOOPBACK,
  idleTimeoutMs: env.AUTH_SESSION_IDLE_MINUTES * MINUTE_MS,
  absoluteTimeoutMs: env.AUTH_SESSION_ABSOLUTE_MINUTES * MINUTE_MS,
});
