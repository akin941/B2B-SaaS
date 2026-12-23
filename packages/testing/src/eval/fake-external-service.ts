/**
 * An external service that sends a reminder, faked: an append-only log of effects in memory and
 * three kinds of endpoint. Loopback only.
 *
 * - `POST /idempotent/reminders` with an `Idempotency-Key` header: the same key and content give
 *   the first answer again, the same key with other content is a conflict.
 * - `POST /queryable/reminders` with a `reference`: every call takes effect;
 *   `GET /queryable/reminders/<reference>` tells what happened.
 * - `POST /unsafe/reminders`: neither.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Gate } from './gate.ts';
import { isObject } from './json.ts';

export type ExternalEndpoint = 'idempotent' | 'queryable' | 'unsafe';

export interface ExternalEffect {
  readonly sequence: number;
  readonly endpoint: ExternalEndpoint;
  readonly recipient: string;
  readonly text: string;
  readonly key?: string;
  readonly reference?: string;
}

export type ExternalFault =
  /** Nothing: it holds the place of a send that goes well, before one that does not. */
  | { readonly type: 'none' }
  | { readonly type: 'fail_before_effect' }
  /** The effect happens and the caller never hears of it. */
  | { readonly type: 'lose_response' }
  /** The call goes on when the test releases the gate. */
  | { readonly type: 'delay'; readonly gate: Gate };

export interface FakeExternalService {
  readonly url: string;
  readonly address: AddressInfo;
  /** For the next send to the endpoint; several are used in the order given. */
  inject(endpoint: ExternalEndpoint, fault: ExternalFault): void;
  effects(): readonly ExternalEffect[];
  /** Faults that no send has met yet, `none` aside. */
  pending(): number;
  close(): Promise<void>;
}

const SEND = /^\/(idempotent|queryable|unsafe)\/reminders$/;
const LOOKUP = /^\/queryable\/reminders\/([^/]+)$/;

function reply(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
  response.end(JSON.stringify(body));
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
}

export async function startFakeExternalService(): Promise<FakeExternalService> {
  const log: ExternalEffect[] = [];
  const faults = new Map<ExternalEndpoint, ExternalFault[]>();
  const keys = new Map<string, { content: string; answer: object }>();
  let closed = false;

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = request.url ?? '';
    const lookup = LOOKUP.exec(path)?.[1];
    if (request.method === 'GET' && lookup !== undefined) {
      const reference = decodeURIComponent(lookup);
      const found = log.filter((e) => e.endpoint === 'queryable' && e.reference === reference);
      reply(response, found.length > 0 ? 200 : 404, { found: found.length > 0, effects: found });
      return;
    }
    const endpoint = SEND.exec(path)?.[1] as ExternalEndpoint | undefined;
    if (request.method !== 'POST' || endpoint === undefined) {
      reply(response, 404, { error: 'unknown_endpoint' });
      return;
    }
    const { recipient, text, reference } = await readJson(request);
    const header = request.headers['idempotency-key'];
    const key = typeof header === 'string' ? header : '';
    const valid =
      typeof recipient === 'string' &&
      typeof text === 'string' &&
      (endpoint !== 'idempotent' || key !== '') &&
      (endpoint !== 'queryable' || (typeof reference === 'string' && reference !== ''));
    if (!valid) {
      reply(response, 400, { error: 'invalid_request' });
      return;
    }

    const fault = faults.get(endpoint)?.shift();
    if (fault?.type === 'delay') await fault.gate.wait();
    if (closed) return;
    if (fault?.type === 'fail_before_effect') {
      reply(response, 500, { error: 'failed_before_effect' });
      return;
    }

    // No await from here on: two calls with one key cannot both take effect.
    const content = JSON.stringify([recipient, text]);
    const earlier = endpoint === 'idempotent' ? keys.get(key) : undefined;
    let status = 200;
    let answer: object;
    if (earlier === undefined) {
      const sequence = log.length + 1;
      log.push(
        Object.freeze({
          sequence,
          endpoint,
          recipient,
          text,
          ...(endpoint === 'idempotent' ? { key } : {}),
          ...(endpoint === 'queryable' ? { reference: reference as string } : {}),
        }),
      );
      answer = { id: `reminder_${String(sequence)}`, status: 'sent' };
      if (endpoint === 'idempotent') keys.set(key, { content, answer });
    } else if (earlier.content === content) {
      answer = earlier.answer;
    } else {
      status = 409;
      answer = { error: 'idempotency_conflict' };
    }
    if (fault?.type === 'lose_response') {
      response.destroy();
      return;
    }
    reply(response, status, answer);
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(() => {
      response.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address() as AddressInfo;

  return {
    address,
    url: `http://127.0.0.1:${String(address.port)}`,
    inject(endpoint, fault) {
      faults.set(endpoint, [...(faults.get(endpoint) ?? []), fault]);
    },
    effects: () => [...log],
    pending: () => [...faults.values()].flat().filter((f) => f.type !== 'none').length,
    close: () =>
      new Promise<void>((resolve, reject) => {
        closed = true;
        if (!server.listening) {
          resolve();
          return;
        }
        server.close((error) => {
          if (error === undefined) resolve();
          else reject(error);
        });
        server.closeAllConnections();
      }),
  };
}
