// The adapter: `streamText` drives the loop between the model and the tool handles, and this file
// turns what it says into the events of the port.
//
// Retry policy, in this one place: the SDK repeats a model request at most MAX_RETRIES times per
// step, when the provider error is retryable (network failure, 408, 409, 429, 5xx, or the
// provider's own `x-should-retry`). It waits what `retry-after` says if that is under a minute, and
// otherwise 2 s, then 4 s. A response that has begun to give output is not repeated. No tool call
// is ever repeated.
//
// Cost: counted from the usage of each response, and checked after it. No money is reserved: the
// run stops after the response that crosses `maxCostUsd`, so the overrun is at most that one.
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
import { APICallError, jsonSchema, Output, RetryError, streamText, tool } from 'ai';
import { z } from 'zod';
import { byWireName, modelMessages, modelOutput } from './mapping.ts';

export const MAX_RETRIES = 2;
const DEFAULT_MAX_OUTPUT_TOKENS = 4096;
/** The longest delay a timer takes. */
const MAX_TIMER_MS = 2_147_483_647;

export interface ModelPrice {
  readonly inputUsdPerMillion: number;
  readonly outputUsdPerMillion: number;
  readonly cachedInputUsdPerMillion: number;
}

export interface D1Options {
  /** The API root, without `/v1`. The only address the runtime talks to. */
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
  if (APICallError.isInstance(cause)) {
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

async function* run(
  options: D1Options,
  spec: RunSpec,
  tools: readonly ToolHandle[],
  signal: AbortSignal,
): AsyncGenerator<RunEvent> {
  if (signal.aborted) {
    yield { type: 'done', reason: 'cancelled' };
    return;
  }
  const { maxSteps, maxToolCalls, timeoutMs, maxCostUsd } = spec.limits;
  const modelId = options.models[spec.modelProfile];
  const price = modelId === undefined ? undefined : options.prices[modelId];
  if (modelId === undefined || price === undefined) {
    yield { type: 'error', message: 'no model or price for the profile', retryable: false };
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
  // Read through a function: an abort can come during any await.
  const cancelled = () => signal.aborted;

  /** Calls the SDK has announced and whose result has not been passed on. */
  const open = new Map<string, Call>();
  const executions = new Map<string, Promise<ToolOutcome>>();
  const added: Message[] = [];
  let text = '';
  let calls: Call[] = [];
  let results: Result[] = [];
  let toolCalls = 0;
  /** Set from the callbacks of the SDK. */
  const reached = { toolCalls: false, stop: false };
  let finishReason: string | undefined;
  let failed: RunEvent | undefined;
  let finalText = '';

  const invoke = async (handle: ToolHandle, call: ToolCall): Promise<ToolOutcome> => {
    if (stop.aborted) return failure('cancelled');
    if (++toolCalls > maxToolCalls) {
      reached.toolCalls = true;
      return { status: 'denied', reason: 'limit' };
    }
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

  function* result(callId: string, outcome: ToolOutcome): Generator<RunEvent> {
    const call = open.get(callId);
    if (call === undefined) return;
    open.delete(callId);
    results.push({ callId, name: call.name, outcome });
    yield { type: 'toolResult', callId, name: call.name, outcome };
  }

  function* checkpoint(): Generator<RunEvent> {
    if (text === '' && calls.length === 0) return;
    added.push({ role: 'assistant', text, ...(calls.length === 0 ? {} : { toolCalls: calls }) });
    if (results.length > 0) added.push({ role: 'tool', results });
    finalText = text;
    text = '';
    calls = [];
    results = [];
    yield { type: 'checkpoint', messages: [...added] };
  }

  /** Whether the SDK's stream was read to its end. */
  let drained = false;

  try {
    const names = byWireName(tools);
    const apiKey = await options.apiKey();
    // An empty key would make the provider read one from the environment.
    if (apiKey === '') throw new Error('no API key');
    const send = options.fetch ?? fetch;
    const provider = createAnthropic({
      baseURL: `${options.baseUrl.replace(/\/+$/, '')}/v1`,
      apiKey,
      // A redirect would lead to an address we were not given.
      fetch: (input, init) => send(input, { ...init, redirect: 'error' }),
    });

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
      stopWhen: ({ steps }) => {
        const spent = steps.reduce((sum, step) => sum + costOf(step.usage), 0);
        reached.stop = steps.length >= maxSteps || reached.toolCalls || spent > maxCostUsd;
        return reached.stop;
      },
      abortSignal: stop,
      maxRetries: MAX_RETRIES,
      maxOutputTokens: options.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
      // One at a time, in the order the model asked.
      toolCallConcurrency: 1,
      telemetry: { isEnabled: false },
      // The defaults write to the console, errors with the request in them.
      onError: () => undefined,
      onWarning: () => undefined,
    });

    for await (const part of stream.stream) {
      if (part.type === 'text-delta') {
        text += part.text;
        yield { type: 'text', text: part.text };
      } else if (part.type === 'tool-call') {
        const name = names.get(part.toolName)?.name ?? part.toolName;
        const call = { callId: part.toolCallId, name, args: part.input };
        open.set(call.callId, call);
        calls.push(call);
        yield { type: 'toolCallRequested', ...call };
      } else if (part.type === 'tool-result') {
        yield* result(part.toolCallId, part.output as ToolOutcome);
      } else if (part.type === 'tool-error') {
        // A call the SDK refused itself: no handle saw it. It counts as a call all the same.
        if (++toolCalls > maxToolCalls) reached.toolCalls = true;
        const known = names.has(part.toolName);
        yield* result(part.toolCallId, failure(known ? 'invalid_arguments' : 'unknown_tool'));
      } else if (part.type === 'finish-step') {
        finishReason = part.finishReason;
        const { inputTokens = 0, outputTokens = 0, inputTokenDetails } = part.usage;
        yield {
          type: 'usage',
          inputTokens,
          outputTokens,
          cachedInputTokens: inputTokenDetails.cacheReadTokens ?? 0,
          costUsd: costOf(part.usage),
        };
        yield* checkpoint();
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
  // A step that did not end is stored for its calls; a piece of an answer alone is not.
  if (calls.length > 0) yield* checkpoint();

  if (cancelled()) yield { type: 'done', reason: 'cancelled' };
  else if (deadline.signal.aborted) yield { type: 'done', reason: 'limit' };
  else if (failed !== undefined) yield failed;
  else if (reached.toolCalls || (finishReason === 'tool-calls' && reached.stop)) {
    yield { type: 'done', reason: 'limit' };
  } else if (finishReason === 'stop') {
    if (spec.outputSchema === undefined) yield { type: 'done', reason: 'completed' };
    else {
      const fitting = fits(spec.outputSchema, finalText);
      yield fitting === null
        ? { type: 'done', reason: 'failed' }
        : { type: 'done', reason: 'completed', ...fitting };
    }
  } else if (finishReason === 'length' || finishReason === 'content-filter') {
    // Heard to the end, and nothing usable: cut off or refused.
    yield { type: 'done', reason: 'failed' };
  } else {
    yield { type: 'error', message: 'the model response did not end', retryable: false };
  }
}

export function createD1Runtime(options: D1Options): AgentRuntime {
  return Object.freeze({
    run: (spec: RunSpec, tools: readonly ToolHandle[], signal: AbortSignal) =>
      run(options, spec, tools, signal),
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
