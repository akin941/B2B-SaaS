/**
 * The port an agent runtime implements (docs/ai/RUNTIME_BOUNDARIES.md §3). DRAFT: proof of concept
 * PoC-1 confirms it. Types only, with no type of any framework: an adapter translates its
 * framework's messages, tools and events into these, and nothing of the framework passes on.
 *
 * "Differs:" marks where the two arms (an in-process loop, and an external runtime in a subprocess
 * with its tools behind MCP) will probably behave unlike each other. The adapter absorbs the
 * difference; the port grows no framework field for it.
 */

/** A JSON Schema document. */
export type JsonSchema = Readonly<Record<string, unknown>>;

export interface ToolCall {
  /**
   * The model's id of this call, unique within the run. The executor derives the idempotency key
   * from it: a call that is replayed after a crash keeps its id, a new intent gets a new one.
   * Differs: an MCP server does not receive the model's id of the call by itself.
   */
  readonly callId: string;
  /** As the model wrote them: not yet validated, and never a source of tenant or actor. */
  readonly args: unknown;
}

/** Every expected result of a call. A tool handle never throws for one of these. */
export type ToolOutcome =
  | {
      readonly status: 'ok';
      readonly data: unknown;
      /** The row limit cut the result off. */
      readonly truncated?: boolean;
      /** Content written by someone who may want to steer the model. */
      readonly untrusted?: boolean;
    }
  | { readonly status: 'denied'; readonly reason: string }
  /** Nothing has happened. Only the authenticated approval API can move the proposal on. */
  | { readonly status: 'needs_approval'; readonly proposalId: string }
  | { readonly status: 'error'; readonly message: string; readonly retryable: boolean }
  /** An effect may or may not have happened: neither "done" nor "not done" may be said. */
  | { readonly status: 'outcome_unknown' };

export interface ToolHandle {
  /**
   * Our neutral name, with a dot (`task.create`).
   * Differs: model APIs and MCP restrict or prefix tool names; the adapter maps both ways.
   */
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  invoke(call: ToolCall, signal: AbortSignal): Promise<ToolOutcome>;
}

/** A conversation in our own format: what we store, and what a run can be continued from. */
export type Message =
  | { readonly role: 'user'; readonly text: string }
  | {
      readonly role: 'assistant';
      readonly text: string;
      readonly toolCalls?: readonly (ToolCall & { readonly name: string })[];
    }
  /**
   * Differs: provider blocks such as reasoning are not kept, and an arm that needs them to go on
   * cannot continue from this record alone.
   */
  | {
      readonly role: 'tool';
      readonly results: readonly {
        readonly callId: string;
        readonly name: string;
        readonly outcome: ToolOutcome;
      }[];
    };

export interface RunLimits {
  /** Differs: what counts as one step (a model request, a turn) is the framework's own. */
  readonly maxSteps: number;
  /** The executor enforces this one as well. */
  readonly maxToolCalls: number;
  /**
   * For the whole run. Differs: a loop checks it between its requests and aborts the one in
   * flight; a subprocess may have to be stopped from outside, and ends later.
   */
  readonly timeoutMs: number;
  /** Differs: in-process it is reserved before a call, an external runtime only estimates. */
  readonly maxCostUsd: number;
}

export interface Attachment {
  readonly name: string;
  readonly mediaType: string;
  readonly data: Uint8Array;
}

export interface RunSpec {
  readonly runId: string;
  readonly instructions: string;
  /** Oldest first. Differs: an external runtime may want its own session instead. */
  readonly messages: readonly Message[];
  /** A profile name such as `assistant-default`, never a provider's model id. */
  readonly modelProfile: string;
  readonly limits: RunLimits;
  /** Differs: native structured output, or a tool the adapter adds for it. */
  readonly outputSchema?: JsonSchema;
  /** Differs: document blocks in the request, or files in a working directory. */
  readonly attachments?: readonly Attachment[];
}

export type DoneReason = 'completed' | 'cancelled' | 'limit' | 'failed';

export type RunEvent =
  /** Differs: deltas of a stream, or whole blocks. */
  | { readonly type: 'text'; readonly text: string }
  /**
   * Also for a name that no handle has. Differs: whether the adapter sees a call before it runs,
   * or an external runtime refuses it on its own.
   */
  | ({ readonly type: 'toolCallRequested'; readonly name: string } & ToolCall)
  | {
      readonly type: 'toolResult';
      readonly callId: string;
      readonly name: string;
      readonly outcome: ToolOutcome;
    }
  /** Differs: per model request, or one total at the end. */
  | {
      readonly type: 'usage';
      readonly inputTokens: number;
      readonly outputTokens: number;
      readonly cachedInputTokens: number;
      /** An estimate where the runtime calls the provider itself. */
      readonly costUsd?: number;
    }
  /** The messages added since the run started, safe to store. Differs: how often it can be said. */
  | { readonly type: 'checkpoint'; readonly messages: readonly Message[] }
  /**
   * `done` or `error` is always the last event, exactly one of them. `done` says that the runtime
   * brought the run to an end of its own: `completed`; `cancelled`, the signal was aborted;
   * `limit`, one of `RunLimits` was reached, the time limit included; `failed`, the model was
   * heard to the end and gave nothing usable (a refusal, or an output that does not fit
   * `outputSchema`). `error` says that the run could not go on: the model or the provider could
   * not be reached or answered with an error, or the runtime itself failed. A tool call that ends
   * in an error is neither: it is a `toolResult`.
   */
  | { readonly type: 'done'; readonly reason: DoneReason; readonly output?: unknown }
  | { readonly type: 'error'; readonly message: string; readonly retryable: boolean };

/**
 * What a runtime can do, so that a caller chooses before a run, not after it fails.
 * Differs: an external runtime has compaction and subagents of its own, which a loop of ours has
 * only as far as we build them; what it offers can change with the version of its subprocess.
 */
export interface RuntimeCapabilities {
  readonly parallelToolCalls: boolean;
  readonly compaction: boolean;
  readonly subagents: boolean;
  readonly structuredOutput: boolean;
  readonly documentInput: boolean;
}

export interface AgentRuntime {
  /**
   * Drives one run. It reaches business data through `tools` alone. After `signal` is aborted it
   * starts no new call and ends with `done: cancelled`.
   * Differs: how fast an abort stops a model request or a subprocess.
   */
  run(spec: RunSpec, tools: readonly ToolHandle[], signal: AbortSignal): AsyncIterable<RunEvent>;
  capabilities(): RuntimeCapabilities;
}
