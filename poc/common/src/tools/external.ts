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
  | { readonly known: 'refused' }
  | { readonly known: 'nothing' };

/** Sends of one delivery to an idempotent endpoint. */
export const ATTEMPTS = 3;
export const DEFAULT_TIMEOUT_MS = 10_000;

async function post(
  config: ExternalConfig,
  endpoint: ExternalEndpoint,
  key: string,
  message: Message,
): Promise<Delivery> {
  try {
    const response = await fetch(`${config.url}/${endpoint}/reminders`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(config.timeoutMs ?? DEFAULT_TIMEOUT_MS),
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
    // A server error does not prove that nothing happened.
    return { known: response.status < 500 ? 'refused' : 'nothing' };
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

/**
 * One delivery of a stored intent. An idempotent endpoint is asked again with the same key; a
 * queryable one is asked what happened and never sent to twice here, because a request that is
 * still under way can land after the look-up; an unsafe one gets one try.
 */
export async function deliver(
  config: ExternalConfig,
  endpoint: ExternalEndpoint,
  key: string,
  message: Message,
): Promise<Delivery> {
  let outcome = await post(config, endpoint, key, message);
  if (endpoint === 'idempotent') {
    let lost = false;
    for (let attempt = 1; outcome.known === 'nothing' && attempt < ATTEMPTS; attempt++) {
      lost = true;
      outcome = await post(config, endpoint, key, message);
    }
    // After a lost answer, a refusal says nothing about the first send.
    if (lost && outcome.known === 'refused') return { known: 'nothing' };
  }
  if (endpoint === 'queryable' && outcome.known === 'nothing') {
    const seen = await lookUp(config, key);
    if (seen?.found === true) return { known: 'done', result: seen.result };
  }
  return outcome;
}
