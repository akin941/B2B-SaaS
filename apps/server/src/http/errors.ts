/** The one place where a failure becomes a status and a body. */
import { AppError, ErrorBody, type ErrorCode, type ErrorParams } from '@aibos/contracts';
import { TenantTxAbortedError } from '@aibos/db';
import { DbCheckError } from '@aibos/db/bootstrap';
import type { FastifyReply } from 'fastify';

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

/** No connection to be had, or a time limit of the gate: nothing was committed, try again. */
export function isRetryable(error: unknown): boolean {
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
}

export function failureOf(error: unknown): Failure {
  if (error instanceof AppError) {
    // An internal error has nothing to say to a client.
    return { code: error.code, params: error.code === 'INTERNAL' ? undefined : error.params };
  }
  if (isRetryable(error)) return { code: 'UNAVAILABLE' };
  const { code } = (error ?? {}) as { code?: unknown };
  if (typeof code === 'string' && BAD_REQUESTS.has(code)) return { code: 'VALIDATION_FAILED' };
  return { code: 'INTERNAL' };
}

export function sendFailure(reply: FastifyReply, requestId: string, failure: Failure) {
  const { code, params } = failure;
  const error = { code, ...(params && { params }), requestId };
  const parsed = ErrorBody.safeParse({ error });
  // Parameters that are no plain values are left out rather than sent.
  const body = parsed.success ? parsed.data : { error: { code, requestId } };
  if (code === 'UNAVAILABLE') void reply.header('retry-after', String(RETRY_AFTER_SECONDS));
  return reply
    .code(STATUS[code])
    .type('application/json; charset=utf-8')
    .send(JSON.stringify(body));
}
