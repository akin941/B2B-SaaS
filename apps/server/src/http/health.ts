/** Liveness and readiness. Neither says what runs, where, or what it depends on. */
import { AppError } from '@aibos/contracts';
import { errorFields, safely, stderrLog, type Log } from './log.ts';
import { defineRoute, type RouteDefinition } from '@aibos/registry';
import { z } from 'zod';

const READY_TIMEOUT_MS = 5_000;
const Healthy = z.strictObject({ status: z.literal('ok') });

export function healthRoutes(dependencies: {
  /** `db.ping` */
  ping: () => Promise<void>;
  log?: Log;
  timeoutMs?: number;
}): readonly RouteDefinition[] {
  const { ping, timeoutMs = READY_TIMEOUT_MS } = dependencies;
  const log = safely(dependencies.log ?? stderrLog);
  let checking: Promise<void> | undefined;
  /** Anyone can ask: however many do, one check runs, and holds one connection. */
  const check = (): Promise<void> =>
    (checking ??= (async () => {
      try {
        await ping();
      } finally {
        checking = undefined;
      }
    })());

  const reason = 'probed by the platform that runs the process, which has no session';
  return [
    defineRoute({
      id: 'health.live',
      method: 'GET',
      path: '/api/v1/health/live',
      access: { kind: 'public', reason },
      response: Healthy,
      handler: () => ({ status: 'ok' }) as const,
    }),
    defineRoute({
      id: 'health.ready',
      method: 'GET',
      path: '/api/v1/health/ready',
      access: { kind: 'public', reason },
      response: Healthy,
      handler: async () => {
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('the database did not answer'));
          }, timeoutMs);
        });
        try {
          await Promise.race([check(), late]);
        } catch (error) {
          // Which check, for who runs the process; the client learns nothing of it.
          const { check: failed } = (error ?? {}) as { check?: unknown };
          log({ event: 'not-ready', check: failed, ...errorFields(error) });
          throw new AppError('UNAVAILABLE');
        } finally {
          clearTimeout(timer);
        }
        return { status: 'ok' } as const;
      },
    }),
  ];
}
