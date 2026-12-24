// The adapter: `streamText` drives the loop between the model and the tool handles, and this file
// turns what it says into the events of the port.
//
// Retry policy, from the source of the SDK. Per step a model request is made at most
// 1 + MAX_RETRIES times. It is repeated when the SDK judges the error retryable: no connection,
// status 408, 409, 429 or 5xx, or an error event that is the very first of the stream and that the
// provider package marks retryable (overloaded, rate limit, api_error). An error inside a stream
// that has begun (after `message_start`, also before any text), where a real overload is likely to
// arrive, is not repeated: the run ends with an `error` that says it may be retried. The
// `x-should-retry` header is not read. The SDK waits what `retry-after` or `retry-after-ms` says if
// that is under a minute, and otherwise 2 s, then 4 s. A repeated request repeats no tool call.
//
// Tool calls: within one run a handle is invoked at most once for a call id. This file guarantees
// it, not the SDK: `ai` 7.1.9 executes the calls of a response again when the response ends twice
// (fixed in 7.1.16, which the trust policy of the repository refuses). Two calls under one id end
// the run in an error. Across runs, after a crash say, it is for the executor's idempotency key.
//
// Cost: counted from the usage of each response, and checked after it. No money is reserved: a run
// ends `limit` after the response that crosses `maxCostUsd`, so the overrun is at most that one.
// A `usage` event without `costUsd` is of a response that was cut off: its counts are what was
// heard until then, a lower bound.
import { createAnthropic } from '@ai-sdk/anthropic';
import type {
  AgentRuntime,
  Message,
  RunEvent,
  RunSpec,
  ToolCall,
  ToolHandle,
  ToolOutcome,
} from '@aibos/ai-ports';
import {
  APICallError,
  jsonSchema,
  type LanguageModelUsage,
  Output,
  RetryError,
  StreamProviderError,
  streamText,
  tool,
  type ModelMessage,
} from 'ai';
import { z } from 'zod';
import { byWireName, modelMessages, modelOutput } from './mapping.ts';

export const MAX_RETRIES = 2;
const DEFAULT_MAX_OUTPUT_TOKENS = 4096;
/** The longest delay a timer takes. */
const MAX_TIMER_MS = 2_147_483_647;
const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/;

export interface ModelPrice {
  readonly inputUsdPerMillion: number;
  readonly outputUsdPerMillion: number;
  readonly cachedInputUsdPerMillion: number;
}

export interface D1Options {
  /** The API root, without `/v1`; `https`, or `http` to this machine. The only address. */
  readonly baseUrl: string;
  /** Asked once per run. The adapter reads no key from the environment. */
  readonly apiKey: () => string | Promise<string>;
  /** Our profile name to the provider's model id. */
  readonly models: Readonly<Record<string, string>>;
  /** By provider model id. A model without a price is not run. */
  readonly prices: Readonly<Record<string, ModelPrice>>;
  readonly maxOutputTokens?: number;
  /** The transport, for a proxy or a test. Redirects are refused whatever it is. */
  readonly fetch?: typeof fetch;
}

/** Breaks the adapter on purpose, for the red controls of the tests. Not exported by the package. */
export interface Flaws {
  readonly swallowsRefusals?: boolean;
  readonly ignoresSignal?: boolean;
  readonly endsTwice?: boolean;
}

type Call = ToolCall & { readonly name: string };

interface Result {
  readonly callId: string;
  readonly name: string;
  readonly outcome: ToolOutcome;
}

const failure = (message: string): ToolOutcome => ({
  status: 'error',
  message,
  retryable: false,
});

/** Without the body of a response or anything of the conversation. */
function modelError(error: unknown): RunEvent {
  const cause: unknown = RetryError.isInstance(error) ? error.lastError : error;
  if (APICallError.isInstance(cause) || StreamProviderError.isInstance(cause)) {
    const status = cause.statusCode === undefined ? 'no response' : String(cause.statusCode);
    return {
      type: 'error',
      message: `model request failed (${status})`,
      retryable: cause.isRetryable,
    };
  }
  return { type: 'error', message: 'the run or the model stream failed', retryable: false };
}

function fits(schema: Readonly<Record<string, unknown>>, text: string): { output: unknown } | null {
  try {
    const parsed = z.fromJSONSchema(schema).safeParse(JSON.parse(text));
    return parsed.success ? { output: parsed.data } : null;
  } catch {
    return null;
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

/** What of a response's usage has been heard before the response ended. */
interface Heard {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

const nothingHeard = (): Heard => ({ inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 });

/** The provider's own stream events that carry usage. */
function hear(heard: Heard, raw: unknown): void {
  const event = raw as {
    type?: string;
    message?: { usage?: Record<string, number> };
    usage?: Record<string, number>;
  };
  const usage = event.type === 'message_start' ? event.message?.usage : event.usage;
  if (usage === undefined) return;
  if (event.type === 'message_start') {
    heard.cachedInputTokens = usage['cache_read_input_tokens'] ?? 0;
    heard.inputTokens =
      (usage['input_tokens'] ?? 0) +
      heard.cachedInputTokens +
      (usage['cache_creation_input_tokens'] ?? 0);
  }
  heard.outputTokens = usage['output_tokens'] ?? heard.outputTokens;
}

/** Our results in place of the SDK's own words, for the calls it refused itself. */
function retold(
  messages: ModelMessage[],
  refused: ReadonlyMap<string, ToolOutcome>,
): ModelMessage[] {
  return messages.map((message) =>
    message.role !== 'tool'
      ? message
      : {
          ...message,
          content: message.content.map((part) => {
            if (part.type !== 'tool-result') return part;
            const outcome = refused.get(part.toolCallId);
            return outcome === undefined ? part : { ...part, output: modelOutput(outcome) };
          }),
        },
  );
}

async function* run(
  options: D1Options,
  flaws: Flaws,
  spec: RunSpec,
  tools: readonly ToolHandle[],
  given: AbortSignal,
): AsyncGenerator<RunEvent> {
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
  // `creator/model` is how the SDK names a model of its hosted gateway: never one of ours.
  const priced =
    price !== undefined &&
    [price.inputUsdPerMillion, price.outputUsdPerMillion, price.cachedInputUsdPerMillion].every(
      (usd) => Number.isFinite(usd) && usd >= 0,
    );
  if (modelId === undefined || !priced || modelId.includes('/')) {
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

  /** Calls the SDK has announced and whose result has not been passed on. */
  const open = new Map<string, Call>();
  /** By call id: what was invoked for it, so that nothing is invoked for it again. */
  const executions = new Map<string, Promise<ToolOutcome>>();
  /** By call id: the step whose response made the call. */
  const madeIn = new Map<string, number>();
  /** Calls that have been passed on to the caller. */
  const announced = new Set<string>();
  let stepNow = 0;
  /** Calls, in the order the model made them, that are over the limit. */
  const overLimit = new Set<string>();
  let toolCalls = 0;
  const added: Message[] = [];
  let text = '';
  let calls: Call[] = [];
  let results: Result[] = [];
  /** Set from the callbacks of the SDK. */
  const reached = { toolCalls: false, stop: false, sameId: false };
  let finishReason: string | undefined;
  let failed: RunEvent | undefined;
  let finalText = '';
  let spent = 0;
  /** A request is out whose usage has not been reported. */
  const request = { open: false };
  let heard = nothingHeard();
  /** The usage of a response that has ended and is not reported yet. */
  let ended: LanguageModelUsage | undefined;

  /** The loop may not ask the model again before the caller has taken what came of a step. */
  let taken = 0;
  let waiting = Promise.withResolvers<undefined>();
  const takenStep = () => {
    taken += 1;
    waiting.resolve(undefined);
    waiting = Promise.withResolvers<undefined>();
  };
  stop.addEventListener(
    'abort',
    () => {
      waiting.resolve(undefined);
    },
    { once: true },
  );

  const invoke = async (handle: ToolHandle, call: ToolCall): Promise<ToolOutcome> => {
    // The SDK starts no call after an abort; the promise of the port does not rest on that.
    if (stop.aborted) return failure('cancelled');
    if (overLimit.has(call.callId)) return { status: 'denied', reason: 'limit' };
    try {
      return await handle.invoke(call, stop);
    } catch {
      // A handle must not throw; if one does, what it did is not known.
      return { status: 'outcome_unknown' };
    }
  };

  const costOf = (usage: {
    inputTokens?: number | undefined;
    outputTokens?: number | undefined;
    inputTokenDetails?: { cacheReadTokens?: number | undefined };
  }): number => {
    const cached = usage.inputTokenDetails?.cacheReadTokens ?? 0;
    return (
      (((usage.inputTokens ?? 0) - cached) * price.inputUsdPerMillion +
        cached * price.cachedInputUsdPerMillion +
        (usage.outputTokens ?? 0) * price.outputUsdPerMillion) /
      1_000_000
    );
  };

  function* usageOf(usage: LanguageModelUsage): Generator<RunEvent> {
    const cost = costOf(usage);
    spent += cost;
    request.open = false;
    ended = undefined;
    heard = nothingHeard();
    yield {
      type: 'usage',
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
      cachedInputTokens: usage.inputTokenDetails.cacheReadTokens ?? 0,
      costUsd: cost,
    };
  }

  function* result(callId: string, outcome: ToolOutcome): Generator<RunEvent> {
    const call = open.get(callId);
    if (call === undefined) return;
    open.delete(callId);
    if (flaws.swallowsRefusals === true && outcome.status === 'denied') return;
    results.push({ callId, name: call.name, outcome });
    yield { type: 'toolResult', callId, name: call.name, outcome };
  }

  /** `whole`: the response was heard to its end, so that its text is an answer. */
  function* checkpoint(whole: boolean): Generator<RunEvent> {
    const said = whole ? text : '';
    text = '';
    if (said === '' && calls.length === 0) return;
    added.push({
      role: 'assistant',
      text: said,
      ...(calls.length === 0 ? {} : { toolCalls: calls }),
    });
    if (results.length > 0) added.push({ role: 'tool', results });
    finalText = said;
    calls = [];
    results = [];
    yield { type: 'checkpoint', messages: [...added] };
  }

  /** Whether the SDK's stream was read to its end. */
  let drained = false;

  try {
    const names = byWireName(tools);
    const apiKey = await unlessAborted(options.apiKey(), stop);
    // An empty key would make the provider read one from the environment.
    if (apiKey === '') throw new Error('no API key');
    const send = options.fetch ?? fetch;
    const provider = createAnthropic({
      baseURL: `${options.baseUrl.replace(/\/+$/, '')}/v1`,
      apiKey,
      fetch: async (input, init) => {
        // On an aborted signal nothing is sent, and nothing is used.
        if (init?.signal?.aborted !== true) request.open = true;
        // A redirect would lead to an address we were not given.
        const response = await send(input, { ...init, redirect: 'error' });
        // A refused request has used nothing.
        if (!response.ok) request.open = false;
        return response;
      },
    });
    const refusalOf = (callId: string, wire: string): ToolOutcome => {
      if (overLimit.has(callId)) return { status: 'denied', reason: 'limit' };
      return failure(names.has(wire) ? 'invalid_arguments' : 'unknown_tool');
    };

    const stream = streamText({
      model: provider(modelId),
      instructions: spec.instructions,
      messages: modelMessages(spec.messages, spec.attachments ?? []),
      tools: Object.fromEntries(
        [...names].map(([wire, handle]) => [
          wire,
          tool({
            description: handle.description,
            // No validator: the arguments go to the handle as the model wrote them.
            inputSchema: jsonSchema(handle.inputSchema),
            execute: (args: unknown, { toolCallId }) => {
              // The first result stands, whatever the arguments are now.
              const held = executions.get(toolCallId);
              if (held !== undefined) return held;
              const execution = invoke(handle, { callId: toolCallId, args });
              executions.set(toolCallId, execution);
              return execution;
            },
            toModelOutput: ({ output }) => modelOutput(output),
          }),
        ]),
      ),
      ...(spec.outputSchema === undefined
        ? {}
        : { output: Output.object({ schema: jsonSchema(spec.outputSchema) }) }),
      // Runs before any of the calls is executed, and sees them in the model's order.
      onLanguageModelCallEnd: ({ content, usage, finishReason: reason }) => {
        if (reason !== 'error' && reason !== 'other') ended = usage;
        const here = new Set<string>();
        for (const part of content) {
          if (part.type !== 'tool-call') continue;
          const id = part.toolCallId;
          const step = madeIn.get(id);
          // Twice in one response, or again in a later one. The end of a response may come twice
          // and calls this again for the same response, which is neither.
          if (here.has(id) || (step !== undefined && step !== stepNow)) reached.sameId = true;
          here.add(id);
          if (step !== undefined) continue;
          madeIn.set(id, stepNow);
          if (++toolCalls <= maxToolCalls) continue;
          overLimit.add(id);
          reached.toolCalls = true;
        }
      },
      prepareStep: async ({ stepNumber, steps, messages }) => {
        stepNow = stepNumber;
        // Holds the next request until the caller has taken the step before it.
        while (stepNumber > taken && !stop.aborted) await waiting.promise;
        const refused = new Map(
          steps.flatMap((step) =>
            step.content.flatMap((part) =>
              part.type === 'tool-call' && part.invalid === true
                ? [[part.toolCallId, refusalOf(part.toolCallId, part.toolName)] as const]
                : [],
            ),
          ),
        );
        return refused.size === 0 ? {} : { messages: retold(messages, refused) };
      },
      stopWhen: ({ steps }) => {
        const cost = steps.reduce((sum, step) => sum + costOf(step.usage), 0);
        reached.stop =
          steps.length >= maxSteps || reached.toolCalls || reached.sameId || cost > maxCostUsd;
        return reached.stop;
      },
      abortSignal: stop,
      maxRetries: MAX_RETRIES,
      maxOutputTokens: options.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
      // One at a time, in the order the model asked.
      toolCallConcurrency: 1,
      // For the usage of a response that is cut off.
      include: { rawChunks: true },
      telemetry: { isEnabled: false },
      // The defaults write to the console, errors with the request in them.
      onError: () => undefined,
      onWarning: () => undefined,
    });

    for await (const part of stream.stream) {
      if (part.type === 'raw') {
        hear(heard, part.rawValue);
      } else if (part.type === 'text-delta') {
        text += part.text;
        yield { type: 'text', text: part.text };
      } else if (part.type === 'tool-call') {
        if (announced.has(part.toolCallId)) continue;
        announced.add(part.toolCallId);
        const name = names.get(part.toolName)?.name ?? part.toolName;
        const call = { callId: part.toolCallId, name, args: part.input };
        open.set(call.callId, call);
        calls.push(call);
        if (flaws.swallowsRefusals !== true || !overLimit.has(call.callId)) {
          yield { type: 'toolCallRequested', ...call };
        }
      } else if (part.type === 'tool-result') {
        yield* result(part.toolCallId, part.output as ToolOutcome);
      } else if (part.type === 'tool-error') {
        // A call the SDK refused itself: no handle saw it.
        yield* result(part.toolCallId, refusalOf(part.toolCallId, part.toolName));
      } else if (part.type === 'finish-step') {
        finishReason = part.finishReason;
        // What has no result by now is not run: the response did not end in a way that allows it.
        for (const callId of [...open.keys()]) {
          yield* result(callId, failure(`not_run: ${part.finishReason}`));
        }
        if (part.finishReason !== 'error' && part.finishReason !== 'other') {
          yield* usageOf(part.usage);
        }
        yield* checkpoint(part.finishReason === 'stop' || part.finishReason === 'tool-calls');
        takenStep();
      } else if (part.type === 'error') {
        failed ??= modelError(part.error);
      }
    }
    drained = true;
  } catch (error) {
    failed ??= modelError(error);
  } finally {
    clearTimeout(timer);
    // The SDK reads ahead on its own. When the caller stops listening, or something failed here,
    // it has to be told, or the loop goes on by itself.
    if (!drained) abandoned.abort();
  }

  const interrupted = cancelled() || deadline.signal.aborted;
  // The SDK does not wait for a tool that is running when it is aborted: we do, so that nothing of
  // the run goes on after its last event.
  for (const callId of [...open.keys()]) {
    const running = executions.get(callId);
    yield* result(
      callId,
      running === undefined ? failure(interrupted ? 'cancelled' : 'not_run') : await running,
    );
  }
  // A response the SDK had heard to its end is reported whole, also when the run was stopped
  // before its step was passed on; of one that was cut off, what was heard.
  if (ended !== undefined) yield* usageOf(ended);
  else if (request.open) yield { type: 'usage', ...heard };
  // A step that did not end is stored for its calls; a piece of an answer alone is not.
  yield* checkpoint(false);

  if (reached.sameId) {
    failed ??= { type: 'error', message: 'the model used a call id twice', retryable: false };
  }

  let last: RunEvent;
  if (cancelled()) last = { type: 'done', reason: 'cancelled' };
  else if (deadline.signal.aborted) last = { type: 'done', reason: 'limit' };
  else if (failed !== undefined) last = failed;
  else if (reached.toolCalls || (finishReason === 'tool-calls' && reached.stop)) {
    last = { type: 'done', reason: 'limit' };
  } else if (finishReason === 'stop') {
    const fitting = spec.outputSchema === undefined ? {} : fits(spec.outputSchema, finalText);
    if (spent > maxCostUsd) last = { type: 'done', reason: 'limit' };
    else if (fitting === null) last = { type: 'done', reason: 'failed' };
    else last = { type: 'done', reason: 'completed', ...fitting };
  } else if (finishReason === 'length' || finishReason === 'content-filter') {
    // Heard to the end, and nothing usable: cut off or refused.
    last = { type: 'done', reason: 'failed' };
  } else {
    last = { type: 'error', message: 'the model response did not end', retryable: false };
  }
  yield last;
  if (flaws.endsTwice === true) yield last;
}

export function createFlawedRuntime(options: D1Options, flaws: Flaws): AgentRuntime {
  return Object.freeze({
    run: (spec: RunSpec, tools: readonly ToolHandle[], signal: AbortSignal) =>
      run(options, flaws, spec, tools, signal),
    capabilities: () => ({
      // The model may ask for several calls in one response; they run one after the other.
      parallelToolCalls: false,
      compaction: false,
      subagents: false,
      structuredOutput: true,
      documentInput: true,
    }),
  });
}

export const createD1Runtime = (options: D1Options): AgentRuntime =>
  createFlawedRuntime(options, {});
