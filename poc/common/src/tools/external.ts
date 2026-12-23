// The calls to the external service (`startFakeExternalService`). A result says what is known: the
// service did it, refused it, or nobody knows.
import type { ExternalEndpoint } from '@aibos/testing';
import type { Message } from './definitions.js';

export interface ExternalConfig {
  readonly url: string;
  /** The kind of endpoint the reminders go to. */
  readonly endpoint: ExternalEndpoint;
  readonly timeoutMs?: number;
}

export type Delivery =
  | { readonly known: 'done'; readonly result: unknown }
  /** A definite refusal of this request. It says nothing about an earlier one. */
  | { readonly known: 'refused' }
  | { readonly known: 'nothing' };

/** Sends of one delivery to an idempotent endpoint. */
export const ATTEMPTS = 3;
export const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * The statuses with which a service says that it did not act. A request that timed out, met a
 * conflict or was told to come later (408, 409, 425, 429), a server error and whatever is not
 * listed prove nothing.
 */
const REFUSALS: ReadonlySet<number> = new Set([400, 401, 403, 404, 405, 410, 413, 415, 422]);

/** One request, abandoned after `deadlineMs`. */
export async function post(
  config: ExternalConfig,
  endpoint: ExternalEndpoint,
  key: string,
  message: Message,
  deadlineMs: number,
): Promise<Delivery> {
  try {
    const response = await fetch(`${config.url}/${endpoint}/reminders`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(deadlineMs),
      headers: {
        'content-type': 'application/json',
        ...(endpoint === 'idempotent' ? { 'idempotency-key': key } : {}),
      },
      body: JSON.stringify({
        ...message,
        ...(endpoint === 'queryable' ? { reference: key } : {}),
      }),
    });
    if (response.ok) return { known: 'done', result: await response.json() };
    return { known: REFUSALS.has(response.status) ? 'refused' : 'nothing' };
  } catch {
    return { known: 'nothing' };
  }
}

/** `null`: the service could not be asked. */
export async function lookUp(
  config: ExternalConfig,
  key: string,
): Promise<{ found: true; result: unknown } | { found: false } | null> {
  try {
    const response = await fetch(`${config.url}/queryable/reminders/${encodeURIComponent(key)}`, {
      redirect: 'error',
      signal: AbortSignal.timeout(config.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    if (response.status === 404) return { found: false };
    if (!response.ok) return null;
    const body = (await response.json()) as { effects?: { sequence?: number }[] };
    const sequence = body.effects?.[0]?.sequence;
    if (sequence === undefined) return null;
    return { found: true, result: { id: `reminder_${String(sequence)}`, status: 'sent' } };
  } catch {
    return null;
  }
}
