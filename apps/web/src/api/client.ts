/**
 * The one way to the API: JSON over the origin of the page, answers checked against the contract.
 * Nothing is kept here and nothing is ever sent twice.
 */
import { ErrorBody, type ErrorParams } from '@aibos/contracts';
import { z } from 'zod';

/** The server refused. `code` is a string: a newer server may know codes that this build does not. */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly code: string;
  readonly params: ErrorParams | undefined;
  readonly requestId: string;
  readonly status: number;
  readonly retryAfterSeconds: number | undefined;

  constructor(given: {
    readonly code: string;
    readonly params?: ErrorParams | undefined;
    readonly requestId: string;
    readonly status: number;
    readonly retryAfterSeconds?: number | undefined;
  }) {
    super(given.code);
    this.code = given.code;
    this.params = given.params;
    this.requestId = given.requestId;
    this.status = given.status;
    this.retryAfterSeconds = given.retryAfterSeconds;
  }
}

/** No answer of the API: offline, a time limit, or a gateway that could not reach it. */
export class NetworkError extends Error {
  override readonly name = 'NetworkError';
}

/** An answer that is not what the contract says. */
export class SchemaError extends Error {
  override readonly name = 'SchemaError';
}

/** A code of a newer server still comes with its request id. */
const UnknownErrorBody = z.object({
  error: z.object({ code: z.string(), requestId: z.string() }),
});

const GATEWAY = new Set([502, 503, 504]);

export const REQUEST_TIMEOUT_MS = 30_000;

export interface Request<T> {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  readonly path: string;
  readonly response: z.ZodType<T>;
  readonly body?: unknown;
}

export type Send = <T>(request: Request<T>) => Promise<T>;

export function createApiClient(options: {
  readonly baseUrl: string;
  readonly fetch: typeof fetch;
  readonly timeoutMs?: number;
}): Send {
  const { baseUrl, timeoutMs = REQUEST_TIMEOUT_MS } = options;
  const send = options.fetch;
  return async <T>({ method, path, response, body }: Request<T>): Promise<T> => {
    let answer: Response;
    let text: string;
    try {
      answer = await send(`${baseUrl}${path}`, {
        method,
        credentials: 'same-origin',
        // A redirect would lead somewhere the contract does not name.
        redirect: 'error',
        headers: {
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await answer.text();
    } catch (cause) {
      throw new NetworkError('no answer', { cause });
    }
    const wrong = (): Error =>
      GATEWAY.has(answer.status)
        ? new NetworkError(`status ${String(answer.status)}`)
        : new SchemaError(`${method} ${path}: status ${String(answer.status)}`);
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw wrong();
    }
    if (answer.ok) {
      const parsed = response.safeParse(value);
      if (parsed.success) return parsed.data;
      throw new SchemaError(`${method} ${path}: the answer does not match the contract`);
    }
    const known = ErrorBody.safeParse(value);
    const error = known.success ? known.data.error : UnknownErrorBody.safeParse(value).data?.error;
    if (!error) throw wrong();
    const wait = Number(answer.headers.get('retry-after') ?? '');
    throw new ApiError({
      code: error.code,
      params: known.success ? known.data.error.params : undefined,
      requestId: error.requestId,
      status: answer.status,
      retryAfterSeconds: Number.isInteger(wait) && wait > 0 ? wait : undefined,
    });
  };
}
