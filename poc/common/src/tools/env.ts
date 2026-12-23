// What the parts of one executor share.
import type { TenantContext } from '@aibos/contracts';
import type { Db, TenantTx } from '@aibos/db';
import type { TrialRecorder } from '@aibos/testing';
import { createHash } from 'node:crypto';
import type { Tool } from './definitions.js';
import type { ExternalConfig } from './external.js';
import type { Rules } from './rules.js';
import type { ToolTables } from './tables.js';

/** Where a test can stop the process, or change what happens next. */
export type CrashPoint =
  | 'internal:beforeCommit'
  | 'external:beforeIntent'
  | 'external:intentStored'
  | 'external:claimed'
  | 'external:sending'
  | 'external:sent'
  | 'external:stored';

export interface ExecutorOptions {
  readonly db: Db;
  /** Bound for the life of the executor. Nothing in a call can change it. */
  readonly ctx: TenantContext;
  readonly runId: string;
  readonly clock: { now(): Date };
  readonly record: Pick<TrialRecorder, 'toolCall' | 'event'>;
  readonly external: ExternalConfig;
  readonly maxToolCalls?: number;
  readonly rowLimit?: number;
  readonly approvalTtlMs?: number;
  /** How long an unknown COMMIT is looked for: at least the transaction limit of `db`. */
  readonly unknownCommit?: { readonly waitMs: number; readonly pollMs: number };
  /** A recorder that fails is reported here, never to a caller. */
  readonly onRecorderError?: (error: unknown) => void;
  /** Tests only: a throw here is a process that dies at that point. */
  readonly hooks?: { at(point: CrashPoint): void | Promise<void> };
}

export interface Env extends ExecutorOptions {
  readonly rules: Rules;
  readonly tools: readonly Tool[];
}

export const tablesOf = (tx: TenantTx) => tx.$extendTables<ToolTables>();

/** What a hook threw: it passes every handler of the executor. */
const crashes = new WeakSet<Error>();
export const isCrash = (error: unknown): boolean => error instanceof Error && crashes.has(error);

export async function at(env: Env, point: CrashPoint): Promise<void> {
  try {
    await env.hooks?.at(point);
  } catch (error) {
    if (error instanceof Error) crashes.add(error);
    throw error;
  }
}

export interface Step {
  readonly id: string;
  readonly kind: 'tool_call' | 'approval' | 'recovery';
  readonly runId: string;
  readonly requestId: string;
  readonly callId: string;
  readonly toolName: string;
  readonly arguments: string;
  /** Of a tool call that counts in its run. */
  readonly seq?: number | null;
}

export interface StepResult {
  readonly decision?: 'allowed' | 'denied' | 'needs_approval' | 'error';
  readonly resultStatus?: 'succeeded' | 'failed' | 'not_run';
  readonly outcome?: unknown;
  readonly proposalId?: string | null;
  readonly detail?: string | null;
}

/** Far above what the tools accept or return; beyond it a marker says what was there. */
export const MAX_STORED = 1_000_000;

/**
 * A text as the record keeps it: whole. NUL and a lone surrogate, which a text column does not
 * keep, make it a JSON string. Over the bound it is a marker with the length and the hash.
 */
export function storable(value: string): string {
  if (value.length > MAX_STORED) {
    const sha256 = createHash('sha256').update(value, 'utf8').digest('hex');
    return JSON.stringify({ truncated: true, length: value.length, sha256 });
  }
  return value.includes('\u0000') || !value.isWellFormed() ? JSON.stringify(value) : value;
}

const resultColumns = (result: StepResult) => ({
  decision: result.decision ?? null,
  result_status: result.resultStatus ?? null,
  outcome: result.outcome === undefined ? null : storable(JSON.stringify(result.outcome)),
  proposal_id: result.proposalId ?? null,
  detail: result.detail == null ? null : storable(result.detail),
});

export async function insertStep(
  env: Env,
  tx: TenantTx,
  step: Step,
  result: StepResult = {},
): Promise<void> {
  await tablesOf(tx)
    .insertInto('poc.run_step')
    .values({
      tenant_id: env.ctx.tenantId,
      id: step.id,
      run_id: storable(step.runId),
      seq: step.seq ?? null,
      kind: step.kind,
      request_id: step.requestId,
      call_id: storable(step.callId),
      tool_name: storable(step.toolName),
      arguments: storable(step.arguments),
      created_at: env.clock.now(),
      ...resultColumns(result),
    })
    .execute();
}

export async function finishStep(tx: TenantTx, id: string, result: StepResult): Promise<void> {
  await tablesOf(tx)
    .updateTable('poc.run_step')
    .set(resultColumns(result))
    .where('id', '=', id)
    .execute();
}

export const describeError = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : 'A value that is not an Error';
