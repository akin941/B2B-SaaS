// The only way from the process of the runtime to an IP network, and so to a model: a socket in the
// directory of the run (what is still open beside it: README.md).
// It holds the key, which the process never sees. It forwards nothing that the process wrote: a
// request is a question whether the model may be asked, one at a time, and the body that goes out
// is written by the adapter. It reads what the model answers, so that calls, usage and the end of
// a response are known from the wire and not from what the runtime says of them.
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { ApiMessage, Said } from './conversation.ts';
import { isObject } from './mapping.ts';

/** What is read of a request of the runtime. */
export interface ApiRequest {
  readonly system: unknown;
  readonly tools: readonly string[];
  readonly messages: readonly ApiMessage[];
  /** All of it, for the red controls, which send it on. */
  readonly body: object;
}

/** A tool call as the model wrote it. */
export type WireCall = Extract<Said, { id: string }>;

/** What of a response's usage has been heard. */
export interface Heard {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

/** One response of the model, as far as it has come. */
export interface Answer {
  readonly heard: Heard;
  /** The texts and calls that have come to their end, in the model's order. */
  readonly said: Said[];
  stopReason: string | undefined;
  /** Settles when no more of it comes: heard to its end, or not. */
  readonly ended: Promise<boolean>;
}

export interface RelayEvents {
  /** It waits for the answer: the body to send, or `null` to send nothing. */
  request(request: ApiRequest): Promise<object | null>;
  /** What was refused, and why. */
  refused(what: string): void;
  /**
   * The provider refused it, or no answer has begun (`undefined`). `sent`: it may have reached the
   * provider, and what came of it there is not known.
   */
  failed(status: number | undefined, sent: boolean): void;
  answer(answer: Answer): void;
  text(text: string): void;
  /** The response has made a call; more of it may come. Told before the runtime hears of it. */
  call(answer: Answer, call: WireCall): void;
  ended(answer: Answer, whole: boolean): void;
}

/** No connection was made, so that nothing has been sent. */
const NOBODY_THERE = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH']);
/** More than the provider takes itself. */
const MAX_BODY_BYTES = 32 * 1024 * 1024;
const RETURNED = ['content-type', 'retry-after', 'retry-after-ms', 'x-should-retry', 'request-id'];

/** `null` for a body over the limit: the rest of it is not read. */
async function bodyOf(request: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const count = (value: unknown): number => (typeof value === 'number' ? value : 0);

function hear(heard: Heard, usage: unknown, start: boolean): void {
  if (!isObject(usage)) return;
  if (start) {
    heard.cachedInputTokens = count(usage['cache_read_input_tokens']);
    heard.inputTokens =
      count(usage['input_tokens']) +
      heard.cachedInputTokens +
      count(usage['cache_creation_input_tokens']);
  }
  if (typeof usage['output_tokens'] === 'number') heard.outputTokens = usage['output_tokens'];
}

/** Reads a response as it goes by. */
function reader(events: RelayEvents) {
  const { promise: ended, resolve } = Promise.withResolvers<boolean>();
  const answer: Answer = {
    heard: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
    said: [],
    stopReason: undefined,
    ended,
  };
  const decoder = new TextDecoder();
  let rest = '';
  let call: { id: string; name: string; json: string } | undefined;
  let text: string | undefined;
  let closed = false;
  const end = (whole: boolean) => {
    if (closed) return;
    closed = true;
    // Told first: whoever waits for the end finds it known.
    events.ended(answer, whole);
    resolve(whole);
  };
  const take = (event: Record<string, unknown>) => {
    const block = isObject(event['content_block']) ? event['content_block'] : {};
    const delta = isObject(event['delta']) ? event['delta'] : {};
    switch (event['type']) {
      case 'message_start': {
        const message = event['message'];
        hear(answer.heard, isObject(message) ? message['usage'] : undefined, true);
        break;
      }
      case 'content_block_start':
        if (block['type'] === 'tool_use') {
          call = { id: String(block['id']), name: String(block['name']), json: '' };
        } else if (block['type'] === 'text') text = '';
        break;
      case 'content_block_delta':
        if (typeof delta['text'] === 'string') {
          text = `${text ?? ''}${delta['text']}`;
          events.text(delta['text']);
        }
        if (typeof delta['partial_json'] === 'string' && call) call.json += delta['partial_json'];
        break;
      case 'content_block_stop': {
        if (text !== undefined) answer.said.push({ text });
        text = undefined;
        if (call === undefined) break;
        const { id, name, json } = call;
        call = undefined;
        let args: unknown = json === '' ? {} : json;
        try {
          if (json !== '') args = JSON.parse(json);
        } catch {
          // Not JSON: the text itself.
        }
        answer.said.push({ id, name, args });
        events.call(answer, { id, name, args });
        break;
      }
      case 'message_delta':
        hear(answer.heard, event['usage'], false);
        if (typeof delta['stop_reason'] === 'string') answer.stopReason = delta['stop_reason'];
        break;
      case 'message_stop':
        end(true);
        break;
    }
  };
  return {
    answer,
    end,
    push(chunk: Uint8Array) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const event: unknown = JSON.parse(line.slice('data:'.length));
        if (isObject(event) && !closed) take(event);
      }
    },
  };
}

export async function startRelay(given: {
  readonly socket: string;
  readonly url: string;
  readonly apiKey: string;
  readonly fetch: typeof fetch;
  readonly signal: AbortSignal;
  readonly events: RelayEvents;
}): Promise<{ close(): Promise<void> }> {
  const { events, signal } = given;

  /** The last request that went on. */
  let forwarding: Promise<void> | undefined;
  /** The one request that is being answered. */
  let current: { readonly gone: AbortSignal; readonly done: Promise<void> } | undefined;

  async function forward(response: ServerResponse, body: object, gone: AbortSignal): Promise<void> {
    if (signal.aborted || gone.aborted) {
      events.failed(undefined, false);
      return;
    }
    let answered: Response;
    try {
      answered = await given.fetch(given.url, {
        method: 'POST',
        // None of the runtime's: it could name a feature of the provider that we do not know of.
        headers: {
          'x-api-key': given.apiKey,
          'content-type': 'application/json',
          accept: 'text/event-stream',
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
        // Also when the runtime has left: nobody would hear the answer, and it is paid for.
        signal: AbortSignal.any([signal, gone]),
        // A redirect would lead to an address we were not given.
        redirect: 'error',
      });
    } catch (error) {
      const cause = error instanceof Error ? error.cause : undefined;
      const code = isObject(cause) ? cause['code'] : undefined;
      events.failed(undefined, !NOBODY_THERE.has(String(code)));
      response.destroy();
      return;
    }
    const returned = RETURNED.flatMap((name) => {
      const value = answered.headers.get(name);
      return value === null ? [] : [[name, value] as const];
    });
    response.writeHead(answered.status, Object.fromEntries(returned));
    if (!answered.ok || answered.body === null) {
      events.failed(answered.status, true);
      response.end(await answered.text());
      return;
    }
    const reading = reader(events);
    events.answer(reading.answer);
    try {
      for await (const chunk of answered.body as AsyncIterable<Uint8Array>) {
        // Read before it is passed on: a call is known here before it can be made.
        reading.push(chunk);
        response.write(chunk);
      }
      response.end();
    } catch {
      response.destroy();
    } finally {
      reading.end(false);
    }
  }

  async function handle(
    incoming: IncomingMessage,
    response: ServerResponse,
    gone: AbortSignal,
  ): Promise<void> {
    const refuse = (what: string, status = 403) => {
      events.refused(what);
      response.writeHead(status, { 'content-type': 'application/json', 'x-should-retry': 'false' });
      const error = { type: 'permission_error', message: what };
      response.end(JSON.stringify({ type: 'error', error }), () => {
        // What is still coming of a body that was not read.
        if (!incoming.complete) incoming.destroy();
      });
    };
    const [path = ''] = (incoming.url ?? '').split('?');
    if (incoming.method !== 'POST' || path !== '/v1/messages') {
      refuse(`${String(incoming.method)} ${path}`);
      return;
    }
    const text = await bodyOf(incoming);
    if (text === null) {
      refuse('a body over the limit', 413);
      return;
    }
    const body: unknown = JSON.parse(text);
    const { tools, messages } = isObject(body) ? body : {};
    if (!isObject(body) || body['stream'] !== true || !Array.isArray(messages)) {
      refuse('not a streamed Messages request');
      return;
    }
    if (!Array.isArray(tools) || !messages.every(isObject)) {
      refuse('not a streamed Messages request');
      return;
    }
    const toSend = await events.request({
      system: body['system'],
      tools: tools.map((tool: unknown) => (isObject(tool) ? String(tool['name']) : '')),
      messages: messages as unknown as ApiMessage[],
      body,
    });
    if (toSend === null) {
      refuse('not a request of the run');
      return;
    }
    forwarding = forward(response, toSend, gone);
    await forwarding;
  }

  const server = createServer((incoming, response) => {
    const left = new AbortController();
    response.once('close', () => {
      left.abort();
    });
    const before = current;
    // One at a time. One whose asker has left is on its way out, and is waited for.
    if (before !== undefined && !before.gone.aborted) {
      events.refused('a second request at once');
      incoming.resume();
      response.writeHead(403, { 'x-should-retry': 'false' }).end();
      return;
    }
    const done = (async () => {
      await before?.done;
      try {
        await handle(incoming, response, left.signal);
      } catch {
        response.destroy();
      } finally {
        if (current?.gone === left.signal) current = undefined;
      }
    })();
    current = { gone: left.signal, done };
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(given.socket, resolve);
  });
  return {
    /** After `signal` is aborted. */
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
      await forwarding;
    },
  };
}
