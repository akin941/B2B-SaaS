/** The one place where a failure becomes a status and a body. */
import { AppError, ErrorBody, type ErrorCode, type ErrorParams } from '@aibos/contracts';
import { TenantTxAbortedError } from '@aibos/db';
import { DbCheckError } from '@aibos/db/bootstrap';
import { LimitExceeded } from './session-limit.ts';

export const STATUS: Readonly<Record<ErrorCode, number>> = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  VERSION_CONFLICT: 409,
  IDEMPOTENCY_MISMATCH: 409,
  RATE_LIMITED: 429,
  UNAVAILABLE: 503,
  INTERNAL: 500,
};

export const RETRY_AFTER_SECONDS = 5;

/** Statement, idle-in-transaction and transaction time limit, as the server reports them. */
const TIME_LIMITS = new Set(['57014', '25P03', '25P04']);

/**
 * No connection to be had, or a time limit of the gate: nothing was committed, try again. Or a port
 * that says so itself, as the session port does when the database did not answer.
 */
export function isRetryable(error: unknown): boolean {
  if (error instanceof AppError) return error.code === 'UNAVAILABLE';
  if (error instanceof DbCheckError) return error.check === 'connection';
  if (!(error instanceof TenantTxAbortedError)) return false;
  let { cause } = error;
  for (let depth = 0; depth < 4 && typeof cause === 'object' && cause !== null; depth++) {
    const { code, cause: next } = cause as { code?: unknown; cause?: unknown };
    if (typeof code === 'string' && TIME_LIMITS.has(code)) return true;
    cause = next;
  }
  return false;
}

/** Fastify's own refusals of what a client sent. */
const BAD_REQUESTS = new Set([
  'FST_ERR_BAD_URL',
  'FST_ERR_MAX_PARAM_LENGTH',
  'FST_ERR_CTP_BODY_TOO_LARGE',
  'FST_ERR_CTP_INVALID_MEDIA_TYPE',
  'FST_ERR_CTP_INVALID_CONTENT_LENGTH',
]);

export interface Failure {
  readonly code: ErrorCode;
  readonly params?: ErrorParams | undefined;
  /** When the same request may be sent again, where that is known. */
  readonly retryAfterSeconds?: number;
}

/** A code that nobody listed, from a caller without types, is an internal error. */
const known = (code: unknown): code is ErrorCode =>
  typeof code === 'string' && Object.hasOwn(STATUS, code);

export function failureOf(error: unknown): Failure {
  if (error instanceof LimitExceeded) {
    return { code: error.code, retryAfterSeconds: error.retryAfterSeconds };
  }
  if (error instanceof AppError) {
    // An internal error has nothing to say to a client.
    if (!known(error.code) || error.code === 'INTERNAL') return { code: 'INTERNAL' };
    return { code: error.code, params: error.params };
  }
  if (isRetryable(error)) return { code: 'UNAVAILABLE' };
  const { code } = (error ?? {}) as { code?: unknown };
  if (typeof code === 'string' && BAD_REQUESTS.has(code)) return { code: 'VALIDATION_FAILED' };
  return { code: 'INTERNAL' };
}

/** The part of a reply that an answer needs: only server.ts knows whose it is. */
interface Sendable<R> {
  header(name: string, value: string): unknown;
  code(status: number): R;
  type(contentType: string): R;
  send(body: string): R;
}

/**
 * `retry` says that nothing was done, so the same request may be sent again. Only then does the
 * answer invite it: after a handler has run, a retry could repeat a write.
 */
export function sendFailure<R extends Sendable<R>>(
  reply: R,
  requestId: string,
  failure: Failure,
  retry = false,
) {
  const { code, params, retryAfterSeconds } = failure;
  const error = { code, ...(params && { params }), requestId };
  const parsed = ErrorBody.safeParse({ error });
  // Parameters that are no plain values are left out rather than sent.
  const body = parsed.success ? parsed.data : { error: { code, requestId } };
  const wait = code === 'UNAVAILABLE' && retry ? RETRY_AFTER_SECONDS : retryAfterSeconds;
  if (wait !== undefined) void reply.header('retry-after', String(wait));
  return reply
    .code(STATUS[code])
    .type('application/json; charset=utf-8')
    .send(JSON.stringify(body));
}
