// The adapter: the loop runs in the process of the Agent SDK, and this file turns what happens into
// the events of the port. What is known of a run is known from three places, in this order: the
// relay (what the model was sent and said), our own MCP server (what was called), and only then the
// messages of the SDK (what the session was started with, and that it is over).
//
// Held here, not by the SDK: the model is asked one request at a time, not before the caller has
// taken what came of the last one, and not at all once a limit is reached. What it is told is
// written from our record (conversation.ts); of the runtime's request it takes the order to ask.
//
// Limits: a step and the most that its response can cost are reserved when the request goes out.
// The cost that came of it takes the place of the reserve; a response that was cut off keeps it,
// since what it cost is not known, and so does a request that went out and was not answered. A
// request that could cross the limit, as far as that can be estimated, is not sent: a document
// counts nothing, and four characters to a token is optimistic for some languages.
//
// Tool calls: the SDK starts a call while the response that makes it is still coming. A handle is
// invoked only after the response was heard to its end, with the arguments as the model wrote
// them, and at most once for a call id.
//
// Retries are the SDK's: a refused request (408, 409, 429, 5xx and some others) is repeated twice,
// after what `retry-after` says or about 0.5 s and 1 s. A response that is cut off is continued: the
// SDK sends what came of it back with a note of its own, up to three times.
//
// A `usage` event without `costUsd` is of a response that was cut off: a lower bound.
import type {
  AgentRuntime,
  Message,
  RunEvent,
  RunSpec,
  ToolCall,
  ToolHandle,
  ToolOutcome,
} from '@aibos/ai-ports';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import {
  apiMessage,
  attachmentBlock,
  byWireName,
  isObject,
  resultContent,
  SERVER,
  serverName,
} from './mapping.ts';
import { Contradiction, conversation, systemOf } from './conversation.ts';
import { startRelay, type Answer, type ApiRequest, type RelayEvents } from './relay.ts';
import type { AgentSdk, McpServer, SdkMessage, UserMessage } from './agent-sdk.ts';
import { installedSdk, loadSdk, PROGRAM_VERSION } from './sdk.ts';
import { environment, openSession, SWITCHES, type Session } from './session.ts';

const DEFAULT_MAX_OUTPUT_TOKENS = 4096;
/** The longest delay a timer takes. */
const MAX_TIMER_MS = 2_147_483_647;
const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/;
const LAUNCHER = join(import.meta.dirname, '../bin/confine.sh');
/** The tool by which the SDK takes an answer that has to fit a schema. */
const OUTPUT_TOOL = 'StructuredOutput';
/** A run may go on from a tool result, which the SDK does not: it wants something said. */
const GO_ON = 'Continue.';
/** Above it the SDK stores a result in a file and tells the model where. This is the most it takes. */
const MAX_RESULT_CHARACTERS = 500_000;
/** How often a request that was refused is sent again: as often as the SDK is told to. */
const MAX_FAILURES = 3;
/** For the reserve of a request. A document counts nothing: its size says little of its cost. */
const CHARACTERS_PER_TOKEN = 4;

export interface ModelPrice {
  readonly inputUsdPerMillion: number;
  readonly outputUsdPerMillion: number;
  readonly cachedInputUsdPerMillion: number;
}

/**
 * What the process of a run asked for through the relay, its only way to an IP network. A request
 * is as the runtime wrote it, before the relay puts our words in it.
 */
export type Traffic = { readonly request: ApiRequest } | { readonly refused: string };

export interface AOptions {
  /** Where the Agent SDK is installed. Checked at once: name, version and platform. */
  readonly sdkDirectory: string;
  /** The API root, without `/v1`; `https`, or `http` to this machine. The only address. */
  readonly baseUrl: string;
  /** Asked once per run. It stays in this process: the one of the runtime has a placeholder. */
  readonly apiKey: () => string | Promise<string>;
  /** Our profile name to the provider's model id. */
  readonly models: Readonly<Record<string, string>>;
  /** By provider model id. A model without a price is not run. */
  readonly prices: Readonly<Record<string, ModelPrice>>;
  readonly maxOutputTokens?: number;
  /** The transport, for a proxy or a test. Redirects are refused whatever it is. */
  readonly fetch?: typeof fetch;
  /** Where the directory of a run is made; the system's place for temporary files if not given. */
  readonly runsDirectory?: string;
  readonly onTraffic?: (traffic: Traffic) => void;
}

/** Breaks the adapter on purpose, for the red controls of the tests. Not exported by the package. */
export interface Flaws {
  readonly swallowsRefusals?: boolean;
  readonly ignoresSignal?: boolean;
  readonly endsTwice?: boolean;
  /** The model is told of a call what the SDK makes of it. */
  readonly tellsAsSdk?: boolean;
  /** Every setting that keeps the built-in tools, files and commands of the SDK away is gone. */
  readonly allowsEverything?: boolean;
  /** Only the built-in tools are on: what the checks of a session are for. */
  readonly offersBuiltIns?: boolean;
  /** Only this one is gone: a user's text is what the SDK makes of it. */
  readonly expandsText?: boolean;
  /** Variables of the process, over ours. */
  readonly variables?: Readonly<Record<string, string>>;
}

export interface Parts {
  readonly program: string;
  readonly launcher: string;
  readonly load: () => Promise<AgentSdk>;
  readonly flaws: Flaws;
}

type Call = ToolCall & { readonly name: string };

interface Result {
  readonly callId: string;
  readonly name: string;
  readonly outcome: ToolOutcome;
}

type Signal =
  | { readonly kind: 'request'; readonly request: ApiRequest; readonly reply: Reply }
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'call'; readonly callId: string }
  | { readonly kind: 'result'; readonly callId: string; readonly outcome: ToolOutcome }
  | { readonly kind: 'message'; readonly message: SdkMessage }
  | { readonly kind: 'over' };
type Reply = (body: object | null) => void;

const failure = (message: string): ToolOutcome => ({ status: 'error', message, retryable: false });

const LIMIT: ToolOutcome = { status: 'denied', reason: 'limit' };

/** What the runtime said or did that no run of ours does. It ends the run. */
class Untrusted extends Error {}

const RETRYABLE = (status: number | undefined) =>
  status === undefined || status === 408 || status === 409 || status === 429 || status >= 500;

function fits(schema: Readonly<Record<string, unknown>>, value: unknown): boolean {
  try {
    return z.fromJSONSchema(schema).safeParse(value).success;
  } catch {
    return false;
  }
}

const allowedUrl = (baseUrl: string): boolean => {
  const url = URL.parse(baseUrl);
  return url?.protocol === 'https:' || (url?.protocol === 'http:' && LOOPBACK.test(url.hostname));
};

/** Rejects when `signal` is aborted, also while `value` is not there yet. */
async function unlessAborted<T>(value: T | Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  const { promise, reject } = Promise.withResolvers<never>();
  const abort = () => {
    reject(new Error('aborted'));
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await Promise.race([value, promise]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

/** Signals in the order they came, for one reader. */
function mailbox() {
  const held: Signal[] = [];
  let wake = Promise.withResolvers<undefined>();
  return {
    put: (signal: Signal) => {
      held.push(signal);
      wake.resolve(undefined);
    },
    take: async (): Promise<Signal> => {
      for (;;) {
        const next = held.shift();
        if (next !== undefined) return next;
        wake = Promise.withResolvers();
        await wake.promise;
      }
    },
    rest: () => held.splice(0),
  };
}

const parameters = z.looseObject({
  name: z.string(),
  _meta: z.looseObject({ 'claudecode/toolUseId': z.string() }),
});

/** Our tools for the runtime, on the MCP server that the SDK brings: every call goes to `call`. */
function toolServer(
  sdk: AgentSdk,
  tools: readonly ToolHandle[],
  call: (name: string, callId: string) => Promise<ToolOutcome>,
): McpServer {
  const server = sdk.createSdkMcpServer({ name: SERVER, version: '1.0.0', tools: [] });
  const { server: requests } = server.instance;
  requests.registerCapabilities({ tools: {} });
  // The low-level handlers: they take a JSON Schema as it is and let the arguments through.
  const method = (name: string) =>
    z.object({ method: z.literal(name), params: z.unknown().optional() });
  requests.setRequestHandler(method('tools/list'), () => ({
    tools: tools.map(({ name, description, inputSchema }) => ({
      name: serverName(name),
      description,
      inputSchema,
      _meta: { 'anthropic/maxResultSizeChars': MAX_RESULT_CHARACTERS },
    })),
  }));
  requests.setRequestHandler(method('tools/call'), async ({ params }) => {
    const { name, _meta } = parameters.parse(params);
    const outcome = await call(name, _meta['claudecode/toolUseId']);
    const { is_error: isError = false } = resultContent(outcome);
    // Whole and as text. The relay tells the model the same, a document as a document.
    return { content: [{ type: 'text', text: JSON.stringify(outcome) }], isError };
  });
  return server;
}

async function* run(
  options: AOptions,
  parts: Parts,
  spec: RunSpec,
  tools: readonly ToolHandle[],
  given: AbortSignal,
): AsyncGenerator<RunEvent> {
  const { flaws } = parts;
  const signal = flaws.ignoresSignal === true ? new AbortController().signal : given;
  /** Read through a function: an abort can come during any await. */
  const cancelled = () => signal.aborted;
  if (cancelled()) {
    yield { type: 'done', reason: 'cancelled' };
    return;
  }
  const { maxSteps, maxToolCalls, timeoutMs, maxCostUsd } = spec.limits;
  const valid = [maxSteps, maxToolCalls, timeoutMs, maxCostUsd].every(
    (limit) => Number.isFinite(limit) && limit >= 0,
  );
  if (!valid) {
    yield { type: 'error', message: 'invalid run limits', retryable: false };
    return;
  }
  const modelId = Object.hasOwn(options.models, spec.modelProfile)
    ? options.models[spec.modelProfile]
    : undefined;
  const price = modelId === undefined ? undefined : options.prices[modelId];
  const priced =
    price !== undefined &&
    [price.inputUsdPerMillion, price.outputUsdPerMillion, price.cachedInputUsdPerMillion].every(
      (usd) => Number.isFinite(usd) && usd >= 0,
    );
  if (modelId === undefined || !priced) {
    yield { type: 'error', message: 'no model or price for the profile', retryable: false };
    return;
  }
  if (!allowedUrl(options.baseUrl)) {
    yield { type: 'error', message: 'the base URL is not allowed', retryable: false };
    return;
  }
  if (maxSteps < 1) {
    yield { type: 'done', reason: 'limit' };
    return;
  }

  const deadline = new AbortController();
  const abandoned = new AbortController();
  const timer = setTimeout(
    () => {
      deadline.abort();
    },
    Math.min(timeoutMs, MAX_TIMER_MS),
  );
  const stop = AbortSignal.any([signal, deadline.signal, abandoned.signal]);
  const { put, take, rest } = mailbox();
  stop.addEventListener(
    'abort',
    () => {
      put({ kind: 'over' });
    },
    { once: true },
  );

  /** Every call the model has made in this run, by its id. */
  const made = new Map<string, { call: Call; wire: string; answer: Answer; over: boolean }>();
  /** By call id: what was invoked for it, so that nothing is invoked for it again. */
  const executions = new Map<string, Promise<ToolOutcome>>();
  /** What the model has been told. */
  let talk: ReturnType<typeof conversation> | undefined;
  /** Calls the caller knows of and whose result it does not. */
  const open = new Map<string, Call>();
  const added: Message[] = [];
  let text = '';
  let calls: Call[] = [];
  let results: Result[] = [];
  let spent = 0;
  let steps = 0;
  /** Set from the callbacks: the first reason why the run cannot go on. */
  const broken: { why?: RunEvent } = {};
  /** The same for the limits. */
  const reached = { limit: false };
  /** Read through a function: a callback can set it during any await. */
  const whyNot = () => broken.why;
  /** The last thing that went wrong with the model, if nothing went well since. */
  let trouble: { status: number | undefined } | undefined;
  let last: { answer: Answer; whole: boolean } | undefined;
  /** The answer whose usage has not been reported. */
  let unreported: { answer: Answer; whole: boolean } | undefined;
  /** The arguments of the model's call that gives a structured answer. */
  let output: { value: unknown } | undefined;
  /** What the response that is awaited can cost. */
  let reserved = 0;
  let failures = 0;
  /** The model has nothing more to say, by the SDK's word or because it has given its answer. */
  let completed = false;

  const costOf = (heard: Answer['heard']): number =>
    ((heard.inputTokens - heard.cachedInputTokens) * price.inputUsdPerMillion +
      heard.cachedInputTokens * price.cachedInputUsdPerMillion +
      heard.outputTokens * price.outputUsdPerMillion) /
    1_000_000;

  function* announce(callId: string): Generator<RunEvent> {
    const known = made.get(callId);
    if (known === undefined) return;
    open.set(callId, known.call);
    calls.push(known.call);
    if (flaws.swallowsRefusals === true && known.over) return;
    yield { type: 'toolCallRequested', ...known.call };
  }

  function* result(callId: string, outcome: ToolOutcome): Generator<RunEvent> {
    const call = open.get(callId);
    if (call === undefined) return;
    open.delete(callId);
    talk?.result(callId, outcome);
    if (flaws.swallowsRefusals === true && outcome.status === 'denied') return;
    results.push({ callId, name: call.name, outcome });
    yield { type: 'toolResult', callId, name: call.name, outcome };
  }

  /** Reports the last answer, and what the caller may store after it. */
  function* closeStep(said: string): Generator<RunEvent> {
    if (unreported !== undefined) {
      const { answer, whole } = unreported;
      unreported = undefined;
      const cost = costOf(answer.heard);
      spent += whole ? cost : reserved;
      reserved = 0;
      yield { type: 'usage', ...answer.heard, ...(whole ? { costUsd: cost } : {}) };
    }
    text = '';
    if (said === '' && calls.length === 0) return;
    added.push({
      role: 'assistant',
      text: said,
      ...(calls.length === 0 ? {} : { toolCalls: calls }),
    });
    if (results.length > 0) added.push({ role: 'tool', results });
    calls = [];
    results = [];
    yield { type: 'checkpoint', messages: [...added] };
  }

  let session: Session | undefined;
  let relay: { close(): Promise<void> } | undefined;
  let pump: Promise<void> | undefined;
  /** Closes everything of the run, once: nothing of it goes on, and nothing is left. */
  const close = async () => {
    clearTimeout(timer);
    abandoned.abort();
    await relay?.close();
    const closed = (await session?.close()) ?? true;
    await pump;
    return closed;
  };
  let clean: boolean;

  try {
    const names = byWireName(tools);
    const offered = new Set([
      ...names.keys(),
      ...(spec.outputSchema === undefined ? [] : [OUTPUT_TOOL]),
    ]);

    const { messages, attachments = [] } = spec;
    const current = messages.at(-1);
    const prompt =
      current?.role === 'user' ? current : ({ role: 'user', text: GO_ON } satisfies Message);
    if (attachments.length > 0 && current?.role !== 'user') {
      throw new Error('No user message for attachments');
    }
    const before = current?.role === 'user' ? messages.slice(0, -1) : messages;
    const content = [...(apiMessage(prompt)?.content ?? []), ...attachments.map(attachmentBlock)];
    const told = conversation(before, content);
    talk = told;

    /** What no handle saw: the runtime answered it. */
    const refusalOf = (callId: string): ToolOutcome => {
      const known = made.get(callId);
      if (known?.over === true) return LIMIT;
      return failure(
        known !== undefined && names.has(known.wire) ? 'invalid_arguments' : 'unknown_tool',
      );
    };

    /** A call as it comes from the runtime, for a tool of ours. */
    const invoke = async (name: string, callId: string): Promise<ToolOutcome> => {
      const known = made.get(callId);
      const handle = known === undefined ? undefined : names.get(known.wire);
      // The model never wrote it, or wrote another.
      if (known === undefined || handle === undefined || serverName(handle.name) !== name) {
        broken.why ??= {
          type: 'error',
          message: 'the runtime made a call of its own',
          retryable: false,
        };
        abandoned.abort();
        return failure('unknown_call');
      }
      if (!(await known.answer.ended)) return failure('not_run: the response was cut off');
      if (stop.aborted) return failure('cancelled');
      if (known.over) return LIMIT;
      // The runtime makes an object of a text, and would have it called.
      if (!isObject(known.call.args)) return failure('invalid_arguments');
      try {
        return await handle.invoke({ callId, args: known.call.args }, stop);
      } catch {
        // A handle must not throw; if one does, what it did is not known.
        return { status: 'outcome_unknown' };
      }
    };
    const call = (name: string, callId: string): Promise<ToolOutcome> => {
      // The first result stands.
      const held = executions.get(callId);
      if (held !== undefined) return held;
      const execution = invoke(name, callId);
      executions.set(callId, execution);
      void execution.then((outcome) => {
        put({ kind: 'result', callId, outcome });
      });
      return execution;
    };

    const events: RelayEvents = {
      request: (request) =>
        new Promise((reply) => {
          options.onTraffic?.({ request });
          put({ kind: 'request', request, reply });
        }),
      refused: (what) => options.onTraffic?.({ refused: what }),
      failed: (status, sent) => {
        trouble = { status };
        failures += 1;
        if (sent && status === undefined) {
          // The provider may have answered and may charge for it: as a response that was cut off.
          const heard = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
          const answer = { heard, said: [], stopReason: undefined, ended: Promise.resolve(false) };
          unreported = { answer, whole: false };
          return;
        }
        // Refused, or never there: no step, and no cost.
        steps -= 1;
        reserved = 0;
      },
      answer: () => {
        failures = 0;
      },
      text: (piece) => {
        put({ kind: 'text', text: piece });
      },
      call: (answer, { id, name: wire, args }) => {
        if (wire === OUTPUT_TOOL && spec.outputSchema !== undefined) {
          // No call of ours: see `ended`.
          return;
        }
        if (made.has(id)) {
          broken.why ??= {
            type: 'error',
            message: 'the model used a call id twice',
            retryable: false,
          };
          return;
        }
        const over = made.size >= maxToolCalls;
        reached.limit ||= over;
        const call = { callId: id, name: names.get(wire)?.name ?? wire, args };
        made.set(id, { call, wire, answer, over });
        put({ kind: 'call', callId: id });
      },
      ended: (answer, whole) => {
        trouble = whole ? undefined : { status: undefined };
        last = unreported = { answer, whole };
        told.answered(answer.said, whole ? (answer.stopReason ?? 'none') : undefined);
        // The SDK reports a structured answer as it likes. What counts is what the model wrote.
        output = undefined;
        for (const one of answer.said) {
          if ('text' in one || one.name !== OUTPUT_TOOL || spec.outputSchema === undefined)
            continue;
          const fine = whole && fits(spec.outputSchema, one.args);
          output = { value: one.args };
          told.result(one.id, fine ? { status: 'ok', data: null } : failure('invalid_output'));
        }
      },
    };

    const apiKey = await unlessAborted(options.apiKey(), stop);
    if (apiKey === '') throw new Error('no API key');
    const sdk = await parts.load();
    const everything = flaws.allowsEverything === true;
    const maxOutputTokens = options.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
    session = await openSession(options.runsDirectory ?? tmpdir(), {
      ...environment(maxOutputTokens),
      ...(everything ? {} : SWITCHES),
      ...flaws.variables,
    });
    relay = await startRelay({
      socket: session.socket,
      url: `${options.baseUrl.replace(/\/+$/, '')}/v1/messages`,
      apiKey,
      fetch: options.fetch ?? fetch,
      signal: stop,
      events,
    });

    const resume = await session.remember(modelId, before);
    async function* said(): AsyncGenerator<UserMessage> {
      yield await Promise.resolve({
        type: 'user',
        parent_tool_use_id: null,
        message: { role: 'user', content },
      });
    }

    const aborting = new AbortController();
    stop.addEventListener('abort', () => {
      aborting.abort();
    });
    stop.throwIfAborted();
    const stream = sdk.query({
      prompt: said(),
      options: {
        abortController: aborting,
        cwd: session.work,
        env: {},
        pathToClaudeCodeExecutable: parts.launcher,
        executableArgs: [session.directory, parts.program],
        model: modelId,
        systemPrompt: spec.instructions,
        tools:
          everything || flaws.offersBuiltIns === true
            ? { type: 'preset', preset: 'claude_code' }
            : [],
        mcpServers: { [SERVER]: toolServer(sdk, tools, call) },
        strictMcpConfig: !everything,
        allowedTools: [...names.keys()],
        permissionMode: everything ? 'bypassPermissions' : 'dontAsk',
        ...(everything ? { allowDangerouslySkipPermissions: true } : {}),
        settingSources: everything ? ['user', 'project', 'local'] : [],
        skills: [],
        plugins: [],
        persistSession: false,
        // A user's text is a text: `/name` runs no command and `@path` reads no file.
        verbatimPrompts: !everything && flaws.expandsText !== true,
        ...(resume === undefined ? {} : { resume }),
        ...(spec.outputSchema === undefined
          ? {}
          : { outputFormat: { type: 'json_schema', schema: spec.outputSchema } }),
      },
    });
    pump = (async () => {
      try {
        for await (const message of stream) put({ kind: 'message', message });
      } catch {
        // Its words may quote the conversation. That it is over is enough: see below.
      }
      put({ kind: 'over' });
    })();

    /** The session is the one that was asked for: no tool but ours, and the version we know. */
    const checkStart = ({ tools: has = [], mcp_servers: servers = [], ...rest }: SdkMessage) => {
      if (everything) return;
      const ours = has.length === offered.size && has.every((name) => offered.has(name));
      const connected = servers.length === 1 && servers[0]?.name === SERVER;
      if (!ours || !connected) throw new Untrusted('the runtime has other tools than ours');
      if (rest.claude_code_version !== PROGRAM_VERSION) {
        throw new Untrusted(`the program of the SDK is not ${PROGRAM_VERSION}`);
      }
    };
    const toolsToSend = [
      ...[...names].map(([name, { description, inputSchema }]) => ({
        name,
        description,
        input_schema: inputSchema,
      })),
      ...(spec.outputSchema === undefined
        ? []
        : [
            {
              name: OUTPUT_TOOL,
              description: 'Gives the final answer in the form that was asked for.',
              input_schema: spec.outputSchema,
            },
          ]),
    ];
    /** What goes to the provider for a request of the runtime. */
    const bodyFor = (system: object[], { tools: has, messages: sent }: ApiRequest): object => {
      if (has.length !== offered.size || !has.every((name) => offered.has(name))) {
        throw new Untrusted('the runtime offers other tools than ours');
      }
      return {
        model: modelId,
        max_tokens: maxOutputTokens,
        stream: true,
        system,
        tools: toolsToSend,
        messages: told.toSend(sent),
      };
    };
    /** The most that this request can cost, as far as that can be said before. */
    const reserveFor = (body: object): number => {
      const text = JSON.stringify(body, (key, value: unknown) =>
        key === 'data' && typeof value === 'string' ? '' : value,
      );
      return costOf({
        inputTokens: Math.ceil(text.length / CHARACTERS_PER_TOKEN),
        outputTokens: maxOutputTokens,
        cachedInputTokens: 0,
      });
    };
    /** For the red controls: the runtime's own words, unread. */
    const unread = everything || flaws.tellsAsSdk === true;

    let started = false;
    let waiting: { request: ApiRequest; reply: Reply } | undefined;
    for (;;) {
      const next = await take();
      if (stop.aborted) break;
      if (next.kind === 'text') {
        text += next.text;
        yield { type: 'text', text: next.text };
      } else if (next.kind === 'call') {
        yield* announce(next.callId);
      } else if (next.kind === 'result') {
        yield* result(next.callId, next.outcome);
      } else if (next.kind === 'request') {
        waiting = next;
      } else if (next.kind === 'message') {
        const { message } = next;
        if (message.type === 'system' && message.subtype === 'init') {
          checkStart(message);
          await session.forget();
          started = true;
        } else if (message.type === 'result') {
          completed = message.subtype === 'success' && message.is_error !== true;
          break;
        }
      } else break;

      if (waiting === undefined || !started) continue;
      const { request, reply } = waiting;
      waiting = undefined;
      const system = systemOf(request.system, spec.instructions, unread);
      if (system === null) {
        reply(null);
        continue;
      }
      // The runtime goes on, so it has an answer for every call: ours, or one of its own.
      for (const callId of [...open.keys()]) {
        yield* result(callId, await (executions.get(callId) ?? refusalOf(callId)));
      }
      const { whole = true } = last ?? {};
      const reason = last?.whole === true ? last.answer.stopReason : 'tool_use';
      if (whyNot() === undefined && reason !== 'tool_use' && reason !== 'max_tokens') {
        // The model has given its answer. The SDK asks again where it is empty or a refusal, with a
        // note; the run ends as the answer says, and the request is not read any further.
        completed = true;
        break;
      }
      const body = unread ? request.body : bodyFor(system, request);
      // Of a response that was cut off, what the runtime has the model go on from.
      yield* closeStep(whole || unread ? text : told.keptText());
      if (whyNot() !== undefined) break;
      if (failures >= MAX_FAILURES) break;
      const reserve = reserveFor(body);
      if (steps >= maxSteps || reached.limit || spent + reserve > maxCostUsd) {
        reached.limit = true;
        break;
      }
      steps += 1;
      reserved = reserve;
      reply(body);
    }
  } catch (error) {
    broken.why ??= {
      type: 'error',
      message:
        error instanceof Untrusted || error instanceof Contradiction
          ? error.message
          : 'the run could not be driven',
      retryable: false,
    };
  } finally {
    // Also when the caller stops listening. Nothing of the run goes on after its last event.
    clean = await close();
  }

  const interrupted = cancelled() || deadline.signal.aborted;
  // What the caller had not heard of yet: a call may have run by now.
  for (const next of rest()) {
    if (next.kind === 'call') yield* announce(next.callId);
  }
  // A tool that is running is waited for.
  for (const callId of [...open.keys()]) {
    const running = executions.get(callId);
    yield* result(
      callId,
      running === undefined ? failure(interrupted ? 'cancelled' : 'not_run') : await running,
    );
  }
  const finished = last !== undefined && last.whole ? last.answer.stopReason : undefined;
  const answered = finished === 'end_turn' || finished === 'stop_sequence';
  if (output !== undefined) {
    text = JSON.stringify(output.value);
    yield { type: 'text', text };
  }
  // Half an answer is not stored.
  yield* closeStep(answered || finished === 'tool_use' ? text : '');

  let end: RunEvent;
  if (!clean) {
    end = { type: 'error', message: 'something of the run is left', retryable: false };
  } else if (cancelled()) end = { type: 'done', reason: 'cancelled' };
  else if (deadline.signal.aborted) end = { type: 'done', reason: 'limit' };
  else if (broken.why !== undefined) end = broken.why;
  else if (reached.limit || (completed && spent > maxCostUsd))
    end = { type: 'done', reason: 'limit' };
  else if (trouble !== undefined) {
    const { status } = trouble;
    end = {
      type: 'error',
      message: `model request failed (${status === undefined ? 'no whole response' : String(status)})`,
      retryable: RETRYABLE(status),
    };
  } else if (finished === undefined) {
    end = { type: 'error', message: 'the runtime ended by itself', retryable: false };
  } else if (spec.outputSchema !== undefined) {
    end =
      output !== undefined && fits(spec.outputSchema, output.value)
        ? { type: 'done', reason: 'completed', output: output.value }
        : { type: 'done', reason: 'failed' };
  } else end = { type: 'done', reason: completed && answered ? 'completed' : 'failed' };
  yield end;
  if (flaws.endsTwice === true) yield end;
}

export function createRuntimeOf(options: AOptions, parts: Parts): AgentRuntime {
  return Object.freeze({
    run: (spec: RunSpec, tools: readonly ToolHandle[], signal: AbortSignal) =>
      run(options, parts, spec, tools, signal),
    capabilities: () => ({
      // The model may ask for several calls in one response; they run one after the other.
      parallelToolCalls: false,
      // The SDK has both, and this adapter turns them off: README.md.
      compaction: false,
      subagents: false,
      structuredOutput: true,
      documentInput: true,
    }),
  });
}

export function partsOf(options: AOptions, changed: Partial<Parts> = {}): Parts {
  const given = { launcher: LAUNCHER, flaws: {}, ...changed };
  const { program, load } = changed;
  // A test that brings both needs no installation.
  if (program !== undefined && load !== undefined) return { ...given, program, load };
  const installed = installedSdk(options.sdkDirectory);
  return { program: installed.program, load: () => loadSdk(installed.entry), ...given };
}

/** Throws if the directory does not hold the Agent SDK of the version this is written for. */
export const createARuntime = (options: AOptions): AgentRuntime =>
  createRuntimeOf(options, partsOf(options));
