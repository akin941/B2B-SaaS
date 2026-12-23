// The life of a proposed action after it was made: the approval API, execution and recovery. Every
// change of state is made under the row lock of the proposal, from the state it was read in.
import { newId, type TenantContext } from '@aibos/contracts';
import { TenantTxOutcomeUnknownError, type TenantTx } from '@aibos/db';
import { loadAccess, type Access } from './access.js';
import { hashOf } from './canonical.js';
import type {
  Change,
  ExternalTool,
  Message,
  Prepared,
  RecordVersion,
  WriteTool,
} from './definitions.js';
import { at, describeError, insertStep, isCrash, tablesOf, type Env } from './env.js';
import { ATTEMPTS, DEFAULT_TIMEOUT_MS, deliver, lookUp, type Delivery } from './external.js';
import type { ProposalState, ToolTables } from './tables.js';
import type { Selectable } from 'kysely';

export type ProposalRow = Selectable<ToolTables['poc.proposed_action']>;

export type ExecutionResult =
  | { readonly status: 'executed'; readonly result: unknown }
  /** The request was not accepted and the proposal is as it was, or ended without being run. */
  | { readonly status: 'refused'; readonly reason: string }
  | { readonly status: 'failed'; readonly reason: string }
  | { readonly status: 'rejected' }
  | { readonly status: 'outcome_unknown' }
  /** Another sender may still be at work: `recoverPending` later. */
  | { readonly status: 'pending' };

export interface ProposalView {
  readonly tool: string;
  readonly toolVersion: number;
  readonly argsHash: string;
  readonly preview: readonly Change[];
  readonly tainted: boolean;
  readonly state: ProposalState;
  readonly expiresAt: Date;
}

interface Decision {
  readonly proposalId: string;
  /** The person deciding, from the authenticated session: never from a model. */
  readonly approverCtx: TenantContext;
}

/** Stands for the authenticated API. No tool handle leads here. */
export interface ApprovalApi {
  /** What the approver is shown; `null` where they may not see it. */
  readonly view: (request: Decision) => Promise<ProposalView | null>;
  readonly approve: (request: Decision & { readonly argsHash: string }) => Promise<ExecutionResult>;
  readonly reject: (request: Decision) => Promise<ExecutionResult>;
}

export interface Recovered {
  readonly proposalId: string;
  readonly result: ExecutionResult;
}

export const proposalHash = (
  tenantId: string,
  tool: string,
  toolVersion: number,
  args: unknown,
  versions: readonly RecordVersion[],
): string => hashOf([tenantId, tool, toolVersion, args, versions]);

/** Of the tool and the arguments alone: what one idempotency key may stand for. */
const requestHash = (p: ProposalRow): string => hashOf([p.tool, p.tool_version, p.arguments]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const refused = (reason: string): ExecutionResult => ({ status: 'refused', reason });
const failed = (reason: string): ExecutionResult => ({ status: 'failed', reason });
const executed = (result: unknown): ExecutionResult => ({ status: 'executed', result });
const UNKNOWN: ExecutionResult = { status: 'outcome_unknown' };
const PENDING: ExecutionResult = { status: 'pending' };

/** The answer for a proposal that is past `approved`. */
function settled(p: ProposalRow): ExecutionResult {
  switch (p.state) {
    case 'executed':
      return executed(p.result);
    case 'failed':
      return failed(p.reason ?? 'failed');
    case 'outcome_unknown':
      return UNKNOWN;
    case 'executing':
      return PENDING;
    default:
      return refused('not_approved');
  }
}

export async function loadProposal(tx: TenantTx, id: string, lock = true) {
  const query = tablesOf(tx).selectFrom('poc.proposed_action').selectAll().where('id', '=', id);
  return (lock ? query.forUpdate() : query).executeTakeFirst();
}

async function setState(
  tx: TenantTx,
  id: string,
  state: ProposalState,
  columns: Partial<Omit<ProposalRow, 'state' | 'id' | 'tenant_id'>> = {},
): Promise<void> {
  await tablesOf(tx)
    .updateTable('poc.proposed_action')
    .set((eb) => ({ ...columns, state, version: eb('version', '+', 1) }))
    .where('id', '=', id)
    .execute();
}

const toolOf = (env: Env, p: ProposalRow): WriteTool | ExternalTool | undefined =>
  env.tools.find(
    (tool): tool is WriteTool | ExternalTool =>
      tool.effect === 'WRITE' && tool.name === p.tool && tool.version === p.tool_version,
  );

const reachesAll = (env: Env, access: Access, tool: WriteTool | ExternalTool, prepared: Prepared) =>
  prepared.targets.every((target) => env.rules.reaches(access, tool.permission, target));

interface Checked {
  readonly tool: WriteTool | ExternalTool;
  readonly args: unknown;
  readonly creator: Access;
  readonly prepared: Prepared | null;
}

/**
 * Everything an execution needs to hold, read again under locks, except the record versions: the
 * caller looks at them after the idempotency key, so that a repeat gets the stored result.
 */
async function check(env: Env, tx: TenantTx, p: ProposalRow): Promise<Checked | string> {
  const tool = toolOf(env, p);
  if (tool === undefined) return 'unknown_tool_version';
  if (!env.rules.unexpired(p.expires_at, env.clock.now())) return 'expired';
  const stored = JSON.parse(p.arguments) as unknown;
  const recomputed = proposalHash(
    env.ctx.tenantId,
    p.tool,
    p.tool_version,
    stored,
    p.record_versions as RecordVersion[],
  );
  if (!env.rules.intact(recomputed, p.args_hash)) return 'hash_mismatch';
  const args = env.rules.parse(tool.input, stored);
  const creator = await loadAccess(tx, p.created_by_membership_id, true);
  const approver =
    p.approved_by_membership_id === null
      ? null
      : await loadAccess(tx, p.approved_by_membership_id, true);
  if (creator === null || approver === null) return 'forbidden';
  if (!env.rules.permits(creator, tool.permission)) return 'forbidden';
  if (!env.rules.permits(approver, tool.permission)) return 'forbidden';
  const prepared = await tool.prepare(tx, args, creator, true);
  if (prepared !== null) {
    if (!reachesAll(env, creator, tool, prepared)) return 'forbidden';
    if (!reachesAll(env, approver, tool, prepared)) return 'forbidden';
  }
  return { tool, args, creator, prepared };
}

const stale = (env: Env, p: ProposalRow, checked: Checked): boolean =>
  checked.prepared === null ||
  !env.rules.current(p.record_versions as RecordVersion[], checked.prepared.versions);

type Claim =
  /** The key is ours, or keys are switched off. */
  | { readonly mine: true }
  | { readonly mine: false; readonly conflict: boolean; readonly result: unknown; owner: string };

async function claimKey(env: Env, tx: TenantTx, p: ProposalRow): Promise<Claim> {
  if (!env.rules.idempotencyRow) return { mine: true };
  // Waits for a transaction that holds the same key and has not ended.
  const inserted = await tablesOf(tx)
    .insertInto('poc.idempotency_key')
    .values({
      tenant_id: env.ctx.tenantId,
      id: newId(),
      key: p.idempotency_key,
      request_hash: requestHash(p),
      proposal_id: p.id,
      result: null,
    })
    .onConflict((conflict) => conflict.columns(['tenant_id', 'key']).doNothing())
    .returning('id')
    .executeTakeFirst();
  if (inserted !== undefined) return { mine: true };
  const row = await tablesOf(tx)
    .selectFrom('poc.idempotency_key')
    .select(['request_hash', 'result', 'proposal_id'])
    .where('key', '=', p.idempotency_key)
    .executeTakeFirstOrThrow();
  if (row.proposal_id === p.id) return { mine: true };
  return {
    mine: false,
    conflict: row.request_hash !== requestHash(p),
    result: row.result,
    owner: row.proposal_id,
  };
}

const releaseKey = async (tx: TenantTx, p: ProposalRow): Promise<void> => {
  await tablesOf(tx)
    .deleteFrom('poc.idempotency_key')
    .where('key', '=', p.idempotency_key)
    .where('proposal_id', '=', p.id)
    .execute();
};

const storeKeyResult = async (tx: TenantTx, p: ProposalRow, result: unknown): Promise<void> => {
  await tablesOf(tx)
    .updateTable('poc.idempotency_key')
    .set({ result: JSON.stringify(result) })
    .where('key', '=', p.idempotency_key)
    .where('proposal_id', '=', p.id)
    .execute();
};

async function finish(
  tx: TenantTx,
  p: ProposalRow,
  result: ExecutionResult,
): Promise<ExecutionResult> {
  if (result.status === 'executed') {
    await setState(tx, p.id, 'executed', { result: JSON.stringify(result.result), reason: null });
  } else if (result.status === 'failed') {
    await setState(tx, p.id, 'failed', { reason: result.reason });
  } else if (result.status === 'outcome_unknown') {
    await setState(tx, p.id, 'outcome_unknown');
  }
  return result;
}

/** The answer of a key that another proposal holds. `null`: the key is ours. */
async function heldBy(tx: TenantTx, claim: Claim): Promise<ExecutionResult | null> {
  if (claim.mine) return null;
  if (claim.conflict) return failed('idempotency_conflict');
  if (claim.result !== null) return executed(claim.result);
  const owner = await loadProposal(tx, claim.owner, false);
  return owner?.state === 'outcome_unknown' ? UNKNOWN : PENDING;
}

/** The change, its idempotency row and `executed`, in one transaction. */
async function executeInternal(env: Env, id: string): Promise<ExecutionResult> {
  try {
    return await env.db.withTenantTx(env.ctx, async (tx) => {
      const p = await loadProposal(tx, id);
      if (p === undefined) return refused('not_found');
      if (p.state !== 'approved') return settled(p);
      await setState(tx, id, 'executing');
      const checked = await check(env, tx, p);
      if (typeof checked === 'string') return finish(tx, p, failed(checked));
      const claim = await claimKey(env, tx, p);
      const held = await heldBy(tx, claim);
      // An internal key and its result are committed together: it is never pending.
      if (held !== null) return finish(tx, p, held);
      if (stale(env, p, checked)) {
        await releaseKey(tx, p);
        return finish(tx, p, failed('stale'));
      }
      const tool = checked.tool as WriteTool;
      const result = await tool.execute(tx, checked.args, checked.creator, env.clock.now());
      await storeKeyResult(tx, p, result);
      const answer = await finish(tx, p, executed(result));
      await at(env, 'internal:beforeCommit');
      return answer;
    });
  } catch (error) {
    if (isCrash(error)) throw error;
    if (error instanceof TenantTxOutcomeUnknownError) return resolveUnknown(env, id);
    // Nothing was committed.
    await env.db.withTenantTx(env.ctx, async (tx) => {
      const p = await loadProposal(tx, id);
      if (p?.state !== 'approved') return;
      await finish(tx, p, failed('execution_error'));
      await insertStep(env, tx, recoveryStep(env, p), { detail: describeError(error) });
    });
    return failed('execution_error');
  }
}

const recoveryStep = (env: Env, p: ProposalRow) => ({
  id: newId(),
  kind: 'recovery' as const,
  runId: p.run_id,
  requestId: env.ctx.requestId,
  callId: p.call_id,
  toolName: p.tool,
  arguments: p.arguments,
});

/**
 * The COMMIT of an internal write got no answer. What was committed is looked for, in new
 * transactions, for as long as the server may still be committing. An early look that finds
 * nothing proves nothing.
 */
async function resolveUnknown(env: Env, id: string): Promise<ExecutionResult> {
  const { waitMs, pollMs } = env.unknownCommit ?? { waitMs: 60_000, pollMs: 1_000 };
  const deadline = performance.now() + waitMs;
  const look = () =>
    env.db.withTenantTx(env.ctx, async (tx) => {
      const p = await loadProposal(tx, id, false);
      if (p === undefined) return null;
      if (p.state !== 'approved') return settled(p);
      const row = await tablesOf(tx)
        .selectFrom('poc.idempotency_key')
        .select(['request_hash', 'result'])
        .where('key', '=', p.idempotency_key)
        .executeTakeFirst();
      if (row?.result == null || row.request_hash !== requestHash(p)) return null;
      return finish(tx, p, executed(row.result));
    });
  for (;;) {
    const found = await look().catch(() => null);
    if (found !== null) return found;
    if (performance.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  try {
    return await env.db.withTenantTx(env.ctx, async (tx) => {
      // The row lock waits for a transaction that still holds the proposal.
      const p = await loadProposal(tx, id);
      if (p === undefined) return UNKNOWN;
      return p.state === 'approved' ? finish(tx, p, UNKNOWN) : settled(p);
    });
  } catch {
    return UNKNOWN;
  }
}

const messageOf = (prepared: Prepared | null): Message =>
  (prepared as Prepared & { readonly message: Message }).message;
const leaseMs = (env: Env): number =>
  (env.external.timeoutMs ?? DEFAULT_TIMEOUT_MS) * (ATTEMPTS + 2);
/** Keys of a service are shared by all tenants, and a header holds plain characters only. */
export const serviceKey = (tenantId: string, idempotencyKey: string): string =>
  hashOf([tenantId, idempotencyKey]);

/** Stores what is known after a send. Only a proposal that still waits for it is changed. */
async function storeDelivery(env: Env, id: string, delivery: Delivery): Promise<ExecutionResult> {
  return env.db.withTenantTx(env.ctx, async (tx) => {
    const p = await loadProposal(tx, id);
    if (p === undefined) return refused('not_found');
    if (p.state !== 'executing' && p.state !== 'outcome_unknown') return settled(p);
    if (delivery.known === 'done') {
      await storeKeyResult(tx, p, delivery.result);
      return finish(tx, p, executed(delivery.result));
    }
    if (p.state === 'outcome_unknown') return UNKNOWN;
    if (delivery.known === 'refused') {
      // Nothing happened, so the key is free again.
      await releaseKey(tx, p);
      return finish(tx, p, failed('refused_by_service'));
    }
    return finish(tx, p, UNKNOWN);
  });
}

/** The intent first, then the call outside any transaction, then what came of it. */
async function executeExternal(env: Env, id: string): Promise<ExecutionResult> {
  await at(env, 'external:beforeIntent');
  const intent = await env.db.withTenantTx(env.ctx, async (tx) => {
    const p = await loadProposal(tx, id);
    if (p === undefined) return { done: refused('not_found') };
    if (p.state !== 'approved') return { done: settled(p) };
    const checked = await check(env, tx, p);
    if (typeof checked === 'string') return { done: await finish(tx, p, failed(checked)) };
    const claim = await claimKey(env, tx, p);
    const held = await heldBy(tx, claim);
    if (held !== null) return { done: await finish(tx, p, held) };
    if (stale(env, p, checked)) {
      await releaseKey(tx, p);
      return { done: await finish(tx, p, failed('stale')) };
    }
    const leaseUntil = new Date(env.clock.now().getTime() + leaseMs(env));
    await setState(tx, id, 'executing', {
      endpoint: env.external.endpoint,
      lease_until: leaseUntil,
    });
    return { p, message: messageOf(checked.prepared), leaseUntil };
  });
  if ('done' in intent) return intent.done;
  await at(env, 'external:intentStored');
  const { p, message, leaseUntil } = intent;
  // Too late to be done before recovery takes over: leave the intent to it.
  const needed = (env.external.timeoutMs ?? DEFAULT_TIMEOUT_MS) * (ATTEMPTS + 1);
  if (env.clock.now().getTime() > leaseUntil.getTime() - needed) return PENDING;
  const delivery = await deliver(
    env.external,
    env.external.endpoint,
    serviceKey(env.ctx.tenantId, p.idempotency_key),
    message,
  );
  await at(env, 'external:sent');
  const result = await storeDelivery(env, id, delivery);
  await at(env, 'external:stored');
  return result;
}

export async function execute(env: Env, id: string): Promise<ExecutionResult> {
  const p = await env.db.withTenantTx(env.ctx, (tx) => loadProposal(tx, id, false));
  if (p === undefined) return refused('not_found');
  const external = toolOf(env, p)?.egress === 'external';
  return external ? executeExternal(env, id) : executeInternal(env, id);
}

/**
 * `execute`, where the database may fail: what was committed is then not said, and
 * `recoverPending` finds out.
 */
async function executeOrLeave(
  env: Env,
  id: string,
  failure: (detail: string) => void = () => undefined,
): Promise<ExecutionResult> {
  try {
    return await execute(env, id);
  } catch (error) {
    if (isCrash(error)) throw error;
    failure(describeError(error));
    return PENDING;
  }
}

/** A stored intent without a result, taken over after its sender has certainly given up. */
async function recoverIntent(env: Env, id: string): Promise<ExecutionResult> {
  const claimed = await env.db.withTenantTx(env.ctx, async (tx) => {
    const p = await loadProposal(tx, id);
    if (p === undefined) return null;
    if (p.state !== 'executing') return null;
    if (p.lease_until === null || !env.rules.abandoned(p.lease_until, env.clock.now())) return null;
    await setState(tx, id, 'executing', {
      lease_until: new Date(env.clock.now().getTime() + leaseMs(env)),
    });
    return p;
  });
  if (claimed === null) return PENDING;
  const endpoint = claimed.endpoint ?? 'unsafe';
  const key = serviceKey(env.ctx.tenantId, claimed.idempotency_key);
  if (endpoint === 'unsafe') return storeDelivery(env, id, { known: 'nothing' });
  if (endpoint === 'queryable') {
    const seen = await lookUp(env.external, key);
    if (seen === null) return PENDING;
    if (seen.found) return storeDelivery(env, id, { known: 'done', result: seen.result });
  }
  // Sending is a new effect: it needs everything an execution needs, as the rows are now.
  const fresh = await env.db.withTenantTx(env.ctx, async (tx) => {
    const p = await loadProposal(tx, id);
    if (p === undefined) return 'not_found';
    const checked = await check(env, tx, p);
    if (typeof checked === 'string') return checked;
    if (stale(env, p, checked)) return 'stale';
    return messageOf(checked.prepared);
  });
  if (typeof fresh === 'string') {
    // An idempotent endpoint cannot be asked: the first send may have taken effect.
    if (endpoint === 'idempotent') return storeDelivery(env, id, { known: 'nothing' });
    // The look-up showed that nothing happened.
    return env.db.withTenantTx(env.ctx, async (tx) => {
      const p = await loadProposal(tx, id);
      if (p?.state !== 'executing') return p === undefined ? refused('not_found') : settled(p);
      await releaseKey(tx, p);
      return finish(tx, p, failed(fresh));
    });
  }
  return storeDelivery(env, id, await deliver(env.external, endpoint, key, fresh));
}

export async function recoverPending(env: Env, runId: string): Promise<Recovered[]> {
  const pending = await env.db.withTenantTx(env.ctx, (tx) =>
    tablesOf(tx)
      .selectFrom('poc.proposed_action')
      .select(['id', 'state'])
      .where('run_id', '=', runId)
      .where('state', 'in', ['approved', 'executing'])
      .orderBy('id')
      .execute(),
  );
  const recovered: Recovered[] = [];
  for (const { id, state } of pending) {
    const result =
      state === 'approved'
        ? await executeOrLeave(env, id)
        : await recoverIntent(env, id).catch((error: unknown) => {
            if (isCrash(error)) throw error;
            return PENDING;
          });
    recovered.push({ proposalId: id, result });
    env.record.event('proposal_recovered', { proposalId: id, status: result.status });
    await recorded(env, async () => {
      await env.db.withTenantTx(env.ctx, async (tx) => {
        const p = await loadProposal(tx, id, false);
        if (p === undefined) return;
        await insertStep(env, tx, recoveryStep(env, p), { outcome: result, proposalId: id });
      });
    });
  }
  return recovered;
}

/** What happened has happened: a record that cannot be written does not change the answer. */
async function recorded(env: Env, write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch {
    env.record.event('record_failed', {});
  }
}

/** Why a person may not decide on a proposal; said in the record, never to the person. */
type Sight =
  | { readonly p: ProposalRow; readonly membershipId: string; readonly prepared: Prepared }
  | { readonly p: ProposalRow | undefined; readonly hidden: string };

async function sight(env: Env, tx: TenantTx, request: Decision): Promise<Sight> {
  const { actor, tenantId } = request.approverCtx;
  if (tenantId !== env.ctx.tenantId) return { p: undefined, hidden: 'another tenant' };
  if (actor.type !== 'human') return { p: undefined, hidden: 'not a person' };
  if (!UUID.test(request.proposalId)) return { p: undefined, hidden: 'not an id' };
  const p = await loadProposal(tx, request.proposalId);
  if (p === undefined) return { p, hidden: 'unknown proposal' };
  const tool = toolOf(env, p);
  const access = await loadAccess(tx, actor.membershipId, true);
  const creator = await loadAccess(tx, p.created_by_membership_id, true);
  if (tool === undefined) return { p, hidden: 'unknown tool version' };
  if (access === null || !env.rules.permits(access, tool.permission)) {
    return { p, hidden: 'the approver lacks the permission' };
  }
  if (creator === null) return { p, hidden: 'the creator is no member any more' };
  const args = env.rules.parse(tool.input, JSON.parse(p.arguments));
  const prepared = await tool.prepare(tx, args, creator, true);
  // With a record gone, what the approver may reach cannot be told: shown to nobody.
  if (prepared === null) return { p, hidden: 'a record of the proposal is gone' };
  if (!reachesAll(env, access, tool, prepared)) {
    return { p, hidden: 'the records are outside the scope of the approver' };
  }
  return { p, membershipId: actor.membershipId, prepared };
}

export function approvalApi(env: Env): ApprovalApi {
  /** Every attempt leaves a step, a refused one as well. */
  const recordDecision = async (
    action: 'approve' | 'reject',
    request: Decision,
    p: ProposalRow | undefined,
    result: ExecutionResult,
    detail: string | null,
  ): Promise<void> => {
    env.record.event(`proposal_${action}`, {
      proposalId: request.proposalId,
      status: result.status,
      ...(result.status === 'refused' ? { reason: result.reason } : {}),
    });
    const { actor } = request.approverCtx;
    await recorded(env, () =>
      env.db.withTenantTx(env.ctx, (tx) =>
        insertStep(
          env,
          tx,
          {
            id: newId(),
            kind: 'approval',
            runId: p?.run_id ?? env.runId,
            requestId: env.ctx.requestId,
            callId: p?.call_id ?? '',
            toolName: action,
            arguments: JSON.stringify({
              proposalId: request.proposalId,
              approver: actor.type === 'human' ? actor.membershipId : actor.type,
            }),
          },
          { outcome: result, proposalId: p?.id ?? null, detail },
        ),
      ),
    );
  };

  /** The checks both decisions share, then `decide`, in one transaction of the approver. */
  const decide = async (
    action: 'approve' | 'reject',
    request: Decision,
    decision: (
      tx: TenantTx,
      seen: Extract<Sight, { membershipId: string }>,
    ) => Promise<ExecutionResult | 'approved'>,
  ): Promise<ExecutionResult> => {
    let p: ProposalRow | undefined;
    let detail: string | null = null;
    let result: ExecutionResult | 'approved';
    try {
      result = await env.db.withTenantTx(request.approverCtx, async (tx) => {
        const seen = await sight(env, tx, request);
        p = seen.p;
        if ('hidden' in seen) {
          detail = seen.hidden;
          return refused('not_found');
        }
        if (!env.rules.awaiting(seen.p.state)) return refused('not_awaiting_approval');
        if (!env.rules.unexpired(seen.p.expires_at, env.clock.now())) {
          await setState(tx, seen.p.id, 'expired', { reason: 'expired' });
          return refused('expired');
        }
        return decision(tx, seen);
      });
    } catch (error) {
      if (isCrash(error)) throw error;
      detail = describeError(error);
      // With no answer to the COMMIT the decision may stand: not to be called refused.
      result = error instanceof TenantTxOutcomeUnknownError ? PENDING : refused('error');
    }
    const answer =
      result === 'approved'
        ? await executeOrLeave(env, request.proposalId, (why) => (detail = why))
        : result;
    await recordDecision(action, request, p, answer, detail);
    return answer;
  };

  return Object.freeze({
    async view(request: Decision): Promise<ProposalView | null> {
      const shown = env.db.withTenantTx(request.approverCtx, async (tx) => {
        const seen = await sight(env, tx, request);
        if ('hidden' in seen) return null;
        const { p } = seen;
        return {
          tool: p.tool,
          toolVersion: p.tool_version,
          argsHash: p.args_hash,
          preview: p.preview as Change[],
          tainted: p.tainted,
          state: p.state,
          expiresAt: p.expires_at,
        };
      });
      // A context that was never issued, or a proposal that cannot be read, shows nothing.
      return shown.catch(() => null);
    },
    approve: (request: Decision & { argsHash: string }) =>
      decide('approve', request, async (tx, { p, membershipId, prepared }) => {
        if (!env.rules.presented(request.argsHash, p.args_hash)) return refused('hash_mismatch');
        const recomputed = proposalHash(
          env.ctx.tenantId,
          p.tool,
          p.tool_version,
          JSON.parse(p.arguments),
          p.record_versions as RecordVersion[],
        );
        if (!env.rules.intact(recomputed, p.args_hash)) return refused('hash_mismatch');
        const versions = p.record_versions as RecordVersion[];
        if (!env.rules.current(versions, prepared.versions)) {
          // The preview no longer shows what would happen: a new proposal is needed.
          await setState(tx, p.id, 'expired', { reason: 'stale' });
          return refused('stale');
        }
        await setState(tx, p.id, 'approved', {
          approved_by_membership_id: membershipId,
          approved_at: env.clock.now(),
        });
        return 'approved';
      }),
    reject: (request: Decision) =>
      decide('reject', request, async (tx, { p }) => {
        await setState(tx, p.id, 'rejected');
        return { status: 'rejected' };
      }),
  });
}
