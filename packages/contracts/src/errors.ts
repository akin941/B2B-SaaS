/**
 * What a server tells a client about a failure: a code the client translates, never display text.
 * A record that belongs to someone else is `NOT_FOUND`, the same as one that does not exist.
 */
import { z } from 'zod';
import { RequestId } from './context.ts';

export const ErrorCode = z.enum([
  'VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'VERSION_CONFLICT',
  'IDEMPOTENCY_MISMATCH',
  'RATE_LIMITED',
  /** Temporarily: the same request may succeed later. */
  'UNAVAILABLE',
  'INTERNAL',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** Shown to the client as they are: only values that are safe to show. */
export type ErrorParams = Readonly<Record<string, string | number | boolean>>;

/** The body of every error response. */
export const ErrorBody = z.strictObject({
  error: z.strictObject({
    code: ErrorCode,
    params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).exactOptional(),
    requestId: RequestId,
  }),
});
export type ErrorBody = z.infer<typeof ErrorBody>;

export class AppError extends Error {
  override readonly name = 'AppError';
  readonly code: ErrorCode;
  readonly params: ErrorParams | undefined;

  constructor(code: ErrorCode, params?: ErrorParams) {
    super(code);
    this.code = code;
    this.params = params;
  }
}
