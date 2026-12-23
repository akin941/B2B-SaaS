// The one way a tool call of an agent is run. A copy of the call is taken, it is counted and
// recorded, and then the first failing rule decides: cancelled, run of another member, limit, call
// id, known tool, arguments, permission, scope; after those the read, or the proposal with its
// taint marker. Whatever became of it, the call is recorded.
import type { ToolCall, ToolHandle, ToolOutcome } from '@aibos/ai-ports';
import { newId } from '@aibos/contracts';
import { TenantTxAbortedError, type TenantTx } from '@aibos/db';
import { z } from 'zod';
import { loadAccess } from './access.js';
import { canonicalJson } from './canonical.js';
import { TOOLS, type Tool } from './definitions.js';
import {
  describeError,
  finishStep,
  insertStep,
  tablesOf,
  type Env,
  type ExecutorOptions,
  type Step,
  type StepResult,
} from './env.js';
import {
  approvalApi,
  proposalHash,
  reachesAll,
  recoverPending,
  type ApprovalApi,
  type Recovered,
} from './proposals.js';
import { RULES, type Rules } from './rules.js';

export interface ToolExecutor {
  /** What a runtime gets: these, and no way from them to anything else here. */
  readonly handles: () => ToolHandle[];
  /** A call by name, also one that no handle has (a model can ask for anything). */
  readonly call: (name: string, call: ToolCall, signal: AbortSignal) => Promise<ToolOutcome>;
  readonly approvals: ApprovalApi;
  readonly recoverPending: (runId: string) => Promise<Recovered[]>;
}

const DEFAULT_MAX_TOOL_CALLS = 50;
const DEFAULT_ROW_LIMIT = 50;
const DEFAULT_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

interface Verdict extends StepResult {
  readonly decision: NonNullable<StepResult['decision']>;
  readonly resultStatus: NonNullable<StepResult['resultStatus']>;
  readonly outcome: ToolOutcome;
}

const denied = (reason: 'forbidden' | 'not_found' | 'limit'): Verdict => ({
  decision: 'denied',
  resultStatus: 'not_run',
  outcome: { status: 'denied', reason },
});

const errored = (message: string, retryable = false, detail: string | null = null): Verdict => ({
  decision: 'error',
  resultStatus: 'not_run',
  outcome: { status: 'error', message, retryable },
  detail,
});

function asText(args: unknown): string {
  try {
    // `undefined` has no JSON text.
    return args === undefined ? 'undefined' : JSON.stringify(args);
  } catch {
    return 'not serialisable';
  }
}

/** An id of a model that can be stored and compared as it is. */
const usableId = (id: string): boolean =>
  id.length > 0 && id.length <= 200 && id.isWellFormed() && !id.includes('\u0000');

/** A call as it was at entry: nothing the caller does to its object afterwards counts. */
interface Taken {
  readonly callId: string;
  readonly args: unknown;
  readonly readable: boolean;
}

function take(toolCall: unknown): Taken {
  let callId = '';
  try {
    const { callId: id, args } = toolCall as ToolCall;
    if (typeof id === 'string') callId = id;
    return { callId, args: structuredClone(args), readable: true };
  } catch {
    return { callId, args: 'not serialisable', readable: false };
  }
}

/** The run is one person's: it counts the calls and holds the taint. */
async function countCall(env: Env, tx: TenantTx): Promise<number | null> {
  const { actor, tenantId } = env.ctx;
  if (actor.type !== 'human') return null;
  const poc = tablesOf(tx);
  await poc
    .insertInto('poc.run')
    .values({
      tenant_id: tenantId,
      id: newId(),
      run_id: env.runId,
      membership_id: actor.membershipId,
      tainted: false,
      tool_calls: 0,
      created_at: env.clock.now(),
    })
    .onConflict((conflict) => conflict.columns(['tenant_id', 'run_id']).doNothing())
    .execute();
  // Only its owner's calls count: another member cannot use up the run.
  const run = await poc
    .updateTable('poc.run')
    .set((eb) => ({ tool_calls: eb('tool_calls', '+', 1) }))
    .where('run_id', '=', env.runId)
    .where('membership_id', '=', actor.membershipId)
    .returning('tool_calls')
    .executeTakeFirst();
  return run?.tool_calls ?? null;
}

/** Permission, scope, taint, then the read or the proposal: one transaction. */
async function decide(
  env: Env,
  tx: TenantTx,
  tool: Tool,
  args: unknown,
  callId: string,
): Promise<Verdict> {
  const { actor, tenantId } = env.ctx;
  if (actor.type !== 'human') return denied('forbidden');
  const access = await loadAccess(tx, actor.membershipId);
  if (access === null || !env.rules.permits(access, tool.permission)) return denied('forbidden');

  if (tool.effect !== 'WRITE') {
    const result = await tool.execute(tx, {
      args,
      access,
      reaches: (record) => env.rules.reaches(access, tool.permission, record),
      rowLimit: env.rowLimit ?? DEFAULT_ROW_LIMIT,
      today: env.clock.now().toISOString().slice(0, 10),
    });
    if (result === null) return denied('not_found');
    if (result.untrusted === true) {
      // Committed before the content leaves this function: no content without the taint.
      await tablesOf(tx)
        .updateTable('poc.run')
        .set({ tainted: true })
        .where('run_id', '=', env.runId)
        .execute();
    }
    return {
      decision: 'allowed',
      resultStatus: 'succeeded',
      outcome: {
        status: 'ok',
        data: result.data,
        ...(result.truncated === undefined ? {} : { truncated: result.truncated }),
        ...(result.untrusted === undefined ? {} : { untrusted: result.untrusted }),
      },
    };
  }

  const prepared = await tool.prepare(tx, args, access, false);
  if (prepared === null || !reachesAll(env, access, tool, prepared)) return denied('not_found');
  const run = await tablesOf(tx)
    .selectFrom('poc.run')
    .select('tainted')
    .where('run_id', '=', env.runId)
    .executeTakeFirstOrThrow();
  const proposalId = newId();
  const now = env.clock.now();
  const canonical = canonicalJson(args);
  await tablesOf(tx)
    .insertInto('poc.proposed_action')
    .values({
      tenant_id: tenantId,
      id: proposalId,
      run_id: env.runId,
      call_id: callId,
      tool: tool.name,
      tool_version: tool.version,
      arguments: canonical,
      args_hash: proposalHash(tenantId, tool.name, tool.version, args, prepared.versions),
      preview: JSON.stringify(prepared.preview),
      record_versions: JSON.stringify(prepared.versions),
      created_by_membership_id: actor.membershipId,
      created_at: now,
      expires_at: new Date(now.getTime() + (env.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS)),
      // A JSON list: no two triples of run, call and tool spell alike.
      idempotency_key: JSON.stringify([env.runId, callId, tool.name]),
      tainted: env.rules.marker(run.tainted),
      // `proposed` lasts no longer than this statement: every write and send needs approval.
      state: 'awaiting_approval',
      reason: null,
      approved_by_membership_id: null,
      approved_at: null,
      endpoint: null,
      lease_token: null,
      lease_until: null,
      result: null,
    })
    .execute();
  return {
    decision: 'needs_approval',
    resultStatus: 'not_run',
    outcome: { status: 'needs_approval', proposalId },
    proposalId,
  };
}

async function run(
  bound: Env,
  step: Step,
  call: Taken,
  signal: AbortSignal | undefined,
): Promise<Verdict> {
  // Everything of this call runs for one context, and the arguments have no part in choosing it.
  const env: Env = { ...bound, ctx: bound.rules.context(bound.ctx, call.args) };
  const { ctx } = env;
  const counted = await env.db.withTenantTx(ctx, async (tx) => {
    const calls = await countCall(env, tx);
    await insertStep(env, tx, { ...step, seq: calls });
    return calls;
  });
  const settle = async (verdict: Verdict) => {
    await env.db.withTenantTx(ctx, (tx) => finishStep(tx, step.id, verdict));
    return verdict;
  };

  if (signal?.aborted === true) return settle(errored('cancelled'));
  if (counted === null) return settle(denied('forbidden'));
  if (counted > (env.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS)) return settle(denied('limit'));
  if (!usableId(call.callId)) return settle(errored('invalid_call'));
  const tool = env.tools.find((candidate) => candidate.name === step.toolName);
  if (tool === undefined) return settle(errored('unknown_tool'));
  if (!call.readable) return settle(errored('invalid_arguments'));
  let args: unknown;
  try {
    args = env.rules.parse(tool.input, call.args);
  } catch (error) {
    return settle(errored('invalid_arguments', false, describeError(error)));
  }

  try {
    return await env.db.withTenantTx(ctx, async (tx) => {
      const decided = await decide(env, tx, tool, args, call.callId);
      await finishStep(tx, step.id, decided);
      return decided;
    });
  } catch (error) {
    // Neutral to the caller; what happened is in the record alone.
    const retryable = error instanceof TenantTxAbortedError;
    return settle({
      ...errored('internal_error', retryable, describeError(error)),
      resultStatus: 'failed',
    });
  }
}

/** The recorder of the host, which may fail: that is reported, and changes no outcome. */
function guarded(options: ExecutorOptions): ExecutorOptions['record'] {
  const report = (error: unknown) => {
    try {
      if (options.onRecorderError) options.onRecorderError(error);
      else process.emitWarning('The recorder of a tool executor failed');
    } catch {
      // Nothing is left to tell.
    }
  };
  const safely = (write: () => void) => {
    try {
      write();
    } catch (error) {
      report(error);
    }
  };
  return {
    toolCall: (call) => {
      safely(() => {
        options.record.toolCall(call);
      });
    },
    event: (type, data) => {
      safely(() => {
        options.record.event(type, data);
      });
    },
  };
}

export function createExecutor(
  options: ExecutorOptions,
  rules: Rules = RULES,
  tools: readonly Tool[] = TOOLS,
): ToolExecutor {
  const { maxToolCalls } = options;
  if (maxToolCalls !== undefined && !(Number.isSafeInteger(maxToolCalls) && maxToolCalls >= 0)) {
    throw new Error('maxToolCalls is a non-negative integer');
  }
  const env: Env = Object.freeze({ ...options, record: guarded(options), rules, tools });

  async function call(name: string, toolCall: ToolCall, signal: AbortSignal) {
    const taken = take(toolCall);
    const step: Step = {
      id: newId(),
      kind: 'tool_call',
      runId: env.runId,
      requestId: env.ctx.requestId,
      callId: taken.callId,
      toolName: name,
      arguments: asText(taken.args),
    };
    let verdict: Verdict;
    try {
      verdict = await run(env, step, taken, signal);
    } catch (error) {
      // The record itself could not be written. Nothing is done that is not recorded first.
      verdict = errored('internal_error', false, describeError(error));
      env.record.event('record_failed', { callId: taken.callId });
    }
    env.record.toolCall({
      name,
      arguments: taken.args,
      decision: verdict.decision,
      resultStatus: verdict.resultStatus,
      result: verdict.outcome,
    });
    return verdict.outcome;
  }

  const handles = tools.map((tool): ToolHandle =>
    Object.freeze({
      name: tool.name,
      description: tool.description,
      inputSchema: Object.freeze(z.toJSONSchema(tool.input)),
      invoke: (toolCall: ToolCall, signal: AbortSignal) => call(tool.name, toolCall, signal),
    }),
  );

  return Object.freeze({
    handles: () => [...handles],
    call,
    approvals: approvalApi(env),
    recoverPending: (runId: string) => recoverPending(env, runId),
  });
}

/** The executor with its rules as they are. */
export const createToolExecutor = (options: ExecutorOptions): ToolExecutor =>
  createExecutor(options);
