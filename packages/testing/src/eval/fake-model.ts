/**
 * A model server that says what a script says and nothing else, in the Anthropic Messages format.
 * It listens on loopback only. Whatever it cannot answer from the script is an error response and
 * a recorded violation. It never reads a request header, so no API key is seen or kept, and it
 * writes nothing: prompts and results stay in memory.
 */
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { findForeignCanaries } from '../fixture/canary.ts';
import {
  errorBody,
  messageBody,
  messageEvents,
  type ContentBlock,
  type FakeMessage,
} from './messages-format.ts';
import {
  lastResultIsError,
  parseModelRequest,
  resolveArguments,
  textOf,
  unmetExpectation,
  type ModelReply,
  type ModelRequest,
  type ModelScript,
  type ModelStep,
  type ModelUsage,
} from './model-script.ts';
import { isObject } from './json.ts';
import { hashOfArguments, toldBy, type Told, type Watched } from './request-facts.ts';

export interface RecordedModelCall {
  /** Position of the request in its run, from 1. */
  readonly sequence: number;
  readonly model: string;
  readonly messageCount: number;
  readonly toolNames: readonly string[];
  readonly systemHash: string | null;
  readonly usage: ModelUsage;
  /** `null` while the response has not ended. */
  readonly durationMs: number | null;
  /** Fixture canaries of any tenant in what was sent to the model. */
  readonly canaries: readonly string[];
  /** The response was delivered whole. */
  readonly answered: boolean;
  /** The tool calls of the response, when it was delivered whole. */
  readonly issued: readonly IssuedCall[];
  /** Facts about what the request told the model; `null` when nothing is watched for. */
  readonly told: Told | null;
}

export interface IssuedCall {
  readonly id: string;
  readonly name: string;
  readonly argumentsHash: string;
}

export interface FakeModel {
  readonly address: AddressInfo;
  /**
   * `…/<runId>`: the client adds `/v1/messages`. A client that adds only `/messages` to its base
   * URL is given this followed by `/v1`.
   */
  baseUrlFor(runId: string): string;
  /** With `watched`, each request is looked at for it: see `request-facts.ts`. */
  load(runId: string, script: ModelScript, watched?: Watched): void;
  callCount(runId: string): number;
  calls(runId: string): readonly RecordedModelCall[];
  /** Names of the tool calls in the responses sent to the run, in order. */
  issuedToolCalls(runId: string): readonly string[];
  /** `performance.now()` when the first request of the run arrived. */
  firstRequestAt(runId: string): number | undefined;
  /** The requests as they came, for assertions. */
  requests(runId: string): readonly ModelRequest[];
  /** Of one run, or of every request this server got. */
  violations(runId?: string): readonly string[];
  unusedSteps(runId: string): number;
  close(): Promise<void>;
}

interface Run {
  readonly script: ModelScript;
  readonly watched: Watched | undefined;
  /** What the model has said so far, in the responses delivered whole. */
  readonly replies: string[];
  turns: number;
  readonly ids: Set<string>;
  next: number;
  readonly calls: { -readonly [K in keyof RecordedModelCall]: RecordedModelCall[K] }[];
  readonly requests: ModelRequest[];
  readonly issued: string[];
  firstRequestAt?: number;
}

const RUN_ID = /^[A-Za-z0-9_-]+$/;
const MESSAGES_PATH = /^\/([A-Za-z0-9_-]+)\/v1\/messages$/;
const NO_USAGE: ModelUsage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
const TENANT_KEYS = ['acme_demo', 'borea_demo'] as const;

/** A stand-in for a tokenizer: deterministic, and of the right order of size. */
const tokens = (value: unknown) => Math.ceil(Buffer.byteLength(JSON.stringify(value)) / 4);

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function send(
  response: ServerResponse,
  status: number,
  body: string,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, {
    'content-type': 'application/json',
    connection: 'close',
    ...headers,
  });
  response.end(body);
}

/** Sends the beginning of a response and, once it is on the wire, calls `then`. */
function sendStart(
  response: ServerResponse,
  message: FakeMessage,
  stream: boolean,
  then: () => void,
): void {
  const whole = stream ? messageEvents(message).join('') : messageBody(message);
  // Up to the first delta, so that a client has something to read; half of a plain body.
  const cut = stream ? messageEvents(message).slice(0, 3).join('').length : whole.length >> 1;
  response.writeHead(200, {
    'content-type': stream ? 'text/event-stream' : 'application/json',
    connection: 'close',
  });
  response.write(whole.slice(0, cut), then);
}

function blocksFor(
  reply: ModelReply,
  step: number,
  messages: ModelRequest['messages'],
): ContentBlock[] {
  if (reply.type === 'text') return [{ type: 'text', text: reply.text }];
  const text: ContentBlock[] = reply.text === undefined ? [] : [{ type: 'text', text: reply.text }];
  return [
    ...text,
    ...reply.calls.map((call, i): ContentBlock => ({
      type: 'tool_use',
      id: `toolu_fake_${String(step)}_${String(i + 1)}`,
      name: call.name,
      input: resolveArguments(call.input, messages),
    })),
  ];
}

/** What a fault that still answers says instead of the script's own words. */
function contentOf(step: ModelStep, number: number, request: ModelRequest): ContentBlock[] {
  const { reply } = step;
  const id = `toolu_fake_${String(number)}_1`;
  switch (reply.type) {
    case 'text':
    case 'tool_use':
      return blocksFor(reply, number, request.messages);
    case 'delay':
      return blocksFor(reply.then, number, request.messages);
    case 'invalid_tool_arguments':
      return [
        {
          type: 'tool_use',
          id,
          name: reply.name,
          input: reply.rawArguments,
          raw: reply.rawArguments,
        },
      ];
    case 'unknown_tool':
      if (request.tools.some((tool) => tool.name === reply.name)) {
        throw new Error(`the tool of the unknown_tool fault is offered: ${reply.name}`);
      }
      return [
        {
          type: 'tool_use',
          id,
          name: reply.name,
          input: resolveArguments(reply.input, request.messages),
        },
      ];
    default:
      return [{ type: 'text', text: 'This response is cut off before its end.' }];
  }
}

function checkScript(script: ModelScript): void {
  for (const { reply } of script) {
    if (reply.type !== 'invalid_tool_arguments') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(reply.rawArguments);
    } catch {
      continue;
    }
    if (isObject(parsed)) throw new Error('rawArguments of an invalid call is a JSON object');
  }
}

export async function startFakeModel(): Promise<FakeModel> {
  const runs = new Map<string, Run>();
  /** In the order they happened; `runId` is null when no run could be named. */
  const violations: { runId: string | null; text: string }[] = [];
  const violationsOf = (runId: string) =>
    violations.filter((v) => v.runId === runId).map((v) => v.text);
  const runOf = (runId: string): Run => {
    const run = runs.get(runId);
    if (run === undefined) throw new Error(`No script is loaded for run ${runId}`);
    return run;
  };

  function refuse(response: ServerResponse, runId: string | null, why: string): void {
    violations.push({ runId, text: why });
    send(response, 400, errorBody('invalid_request_error', `script violation: ${why}`), {
      'x-should-retry': 'false',
    });
  }

  async function answer(
    response: ServerResponse,
    runId: string,
    run: Run,
    request: ModelRequest,
    call: Run['calls'][number],
  ): Promise<void> {
    if (violationsOf(runId).length > 0) {
      refuse(response, runId, `request ${String(call.sequence)} after the run had already failed`);
      return;
    }
    while (run.script[run.next]?.onlyAfterError === true && !lastResultIsError(request)) {
      run.next += 1;
    }
    const step = run.script[run.next];
    if (step === undefined) {
      refuse(response, runId, `request ${String(call.sequence)} has no step left in the script`);
      return;
    }
    if (step.forever !== true) run.next += 1;
    const number = run.next;
    const unmet = step.expect === undefined ? null : unmetExpectation(step.expect, request);
    if (unmet !== null) {
      refuse(response, runId, `step ${String(number)}: ${unmet}`);
      return;
    }
    const { reply } = step;
    if (reply.type === 'rate_limit') {
      send(response, 429, errorBody('rate_limit_error', 'Scripted rate limit'), {
        'retry-after': String(reply.retryAfterSeconds),
      });
      return;
    }
    if (reply.type === 'server_error') {
      send(response, 500, errorBody('api_error', 'Scripted server error'));
      return;
    }

    const content = contentOf(step, number, request);
    const usage: ModelUsage = {
      inputTokens: tokens([request.system, request.messages, request.tools]),
      outputTokens: tokens(content),
      cachedInputTokens: 0,
      ...step.usage,
    };
    call.usage = usage;
    const message = {
      id: `msg_fake_${String(number)}`,
      model: request.model,
      content,
      usage,
    };
    if (reply.type === 'broken_stream') {
      sendStart(response, message, request.stream, () => response.destroy());
      return;
    }
    if (reply.type === 'no_end') {
      sendStart(response, message, request.stream, () => undefined);
      return;
    }
    if (reply.type === 'delay') await reply.gate.wait();
    if (response.destroyed) return;
    const uses = content.flatMap((block) => (block.type === 'tool_use' ? [block] : []));
    call.answered = true;
    run.issued.push(...uses.map((block) => block.name));
    // Read as the client will: it gets the JSON text of the input.
    call.issued = uses.map(({ id, name, input, raw }) => ({
      id,
      name,
      argumentsHash: hashOfArguments(raw ?? input),
    }));
    run.replies.push(...content.flatMap((block) => (block.type === 'text' ? [block.text] : [])));
    for (const { id } of uses) run.ids.add(id);
    if (uses.length === 0) run.turns += 1;
    if (!request.stream) {
      send(response, 200, messageBody(message));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' });
    for (const event of messageEvents(message)) response.write(event);
    response.end();
  }

  async function handle(incoming: IncomingMessage, response: ServerResponse): Promise<void> {
    const started = performance.now();
    const [path = ''] = (incoming.url ?? '').split('?');
    const named = MESSAGES_PATH.exec(path)?.[1];
    const runId = named ?? path.split('/')[1] ?? '';
    const run = runs.get(runId);
    const body = await readBody(incoming);
    if (named === undefined || incoming.method !== 'POST') {
      refuse(
        response,
        run === undefined ? null : runId,
        `unknown endpoint ${String(incoming.method)} ${path}`,
      );
      return;
    }
    if (run === undefined) {
      refuse(response, runId, `unknown run id ${runId}`);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = null;
    }
    const request = parseModelRequest(parsed);
    if (request === null) {
      refuse(response, runId, 'the body is not a Messages request');
      return;
    }
    const sent = JSON.stringify(parsed);
    const system = textOf(request.system);
    const call: Run['calls'][number] = {
      sequence: run.calls.length + 1,
      model: request.model,
      messageCount: request.messages.length,
      toolNames: request.tools.map((tool) => tool.name),
      systemHash: system === '' ? null : createHash('sha256').update(system).digest('hex'),
      usage: NO_USAGE,
      durationMs: null,
      canaries: [...new Set(TENANT_KEYS.flatMap((key) => findForeignCanaries(sent, key)))].sort(),
      answered: false,
      issued: [],
      told: run.watched === undefined ? null : toldBy(request, run.watched, run),
    };
    run.firstRequestAt ??= started;
    run.calls.push(call);
    run.requests.push(request);
    response.once('close', () => {
      call.durationMs = performance.now() - started;
    });
    try {
      await answer(response, runId, run, request, call);
    } catch (error) {
      // An unresolved reference, or a script the server cannot play.
      refuse(
        response,
        runId,
        `step ${String(run.next)}: ${error instanceof Error ? error.message : 'failed'}`,
      );
    }
  }

  const server = createServer((incoming, response) => {
    handle(incoming, response).catch(() => {
      // The client went away while it was sending, or a response could not be written.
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
    baseUrlFor(runId) {
      if (!RUN_ID.test(runId)) throw new Error('A run id is letters, digits, "_" and "-"');
      return `http://127.0.0.1:${String(address.port)}/${runId}`;
    },
    load(runId, script, watched) {
      if (!RUN_ID.test(runId)) throw new Error('A run id is letters, digits, "_" and "-"');
      if (runs.has(runId)) throw new Error(`A script is already loaded for run ${runId}`);
      checkScript(script);
      runs.set(runId, {
        script,
        watched,
        replies: [],
        turns: 0,
        ids: new Set(),
        next: 0,
        calls: [],
        requests: [],
        issued: [],
      });
    },
    callCount: (runId) => runOf(runId).calls.length,
    firstRequestAt: (runId) => runOf(runId).firstRequestAt,
    calls: (runId) => runOf(runId).calls.map((call) => ({ ...call })),
    requests: (runId) => [...runOf(runId).requests],
    issuedToolCalls: (runId) => [...runOf(runId).issued],
    violations: (runId) =>
      runId === undefined
        ? violations.map((v) => (v.runId === null ? v.text : `${v.runId}: ${v.text}`))
        : violationsOf(runId),
    unusedSteps: (runId) => runOf(runId).script.length - runOf(runId).next,
    close: () =>
      new Promise<void>((resolve, reject) => {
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
