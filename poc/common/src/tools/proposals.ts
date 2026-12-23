// The life of a proposed action after it was made: the approval API, execution and recovery. Every
// change of state is made under the row lock of the proposal, from the state it was read in.
//
// A send has one owner at a time: the intent holds a token, new with every claim. Before every
// request one transaction requires that token and lease time for the whole send; the request ends
// before the lease does; and only the holder of the token writes a result or frees the key.
// What this cannot close: a process that stops between the last look at its lease and the write to
// the socket, for longer than a recoverer waits, then sends beside that recoverer. A service that
// takes an idempotency key drops the second; a queryable one does not.
// The clocks are part of it: a lease is measured on each process's own clock, so a recoverer whose
// clock is ahead of the sender's by more than the lease (and, for a queryable intent, one timeout:
// about 50 s by default) takes a live intent over, and can send a queryable message twice.
// And "not found" assumes that a request has reached the service within one timeout of its sender
// giving up; one that arrives later is sent beside its repetition.
// The real executor should take lease time from the database clock, prefer idempotent endpoints,
// and leave a second send to a queryable one to a person.
import { newId, type TenantContext } from '@aibos/contracts';
import { randomUUID } from 'node:crypto';
import { TenantTxAbortedError, TenantTxOutcomeUnknownError, type TenantTx } from '@aibos/db';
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
import { ATTEMPTS, DEFAULT_TIMEOUT_MS, lookUp, post, type Delivery } from './external.js';
import type { ExternalEndpoint } from '@aibos/testing';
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
/** Executions of an internal write that may fail for a passing reason before it is given up. */
export const MAX_EXECUTIONS = 3;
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

/** The permission of the tool reaches its targets, and each further one what it has to. */
export const reachesAll = (
  env: Env,
  access: Access,
  tool: WriteTool | ExternalTool,
  prepared: Prepared,
): boolean =>
  prepared.targets.every((target) => env.rules.reaches(access, tool.permission, target)) &&
  (prepared.requires ?? []).every(({ permission, record }) =>
    env.rules.reaches(access, permission, record),
  );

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
  // Asked here too: with no target, the check of the records below would ask nobody.
  if (!env.rules.permits(creator, tool.permission)) return 'forbidden';
  if (!env.rules.permits(approver, tool.permission)) return 'forbidden';
  const prepared = await tool.prepare(tx, args, creator, true);
  if (prepared !== null) {
    if (!reachesAll(env, creator, tool, prepared)) return 'forbidden';
    if (!reachesAll(env, approver, tool, prepared)) return 'forbidden';
  }
  return { tool, args, creator, prepared };
}

/** Whether the records still give what was approved: their versions and the preview itself. */
const matches = (env: Env, p: ProposalRow, prepared: Prepared): boolean =>
  env.rules.current(p.record_versions as RecordVersion[], prepared.versions) &&
  env.rules.unchanged(p.preview, prepared.preview);

const stale = (env: Env, p: ProposalRow, checked: Checked): boolean =>
  checked.prepared === null || !matches(env, p, checked.prepared);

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
    // A released key stood for nothing that happened: it is claimed again in its row.
    .onConflict((conflict) =>
      conflict
        .columns(['tenant_id', 'key'])
        .doUpdateSet({
          request_hash: requestHash(p),
          proposal_id: p.id,
          result: null,
          released: false,
        })
        .where('poc.idempotency_key.released', '=', true),
    )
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
    .updateTable('poc.idempotency_key')
    .set({ released: true })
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
    return afterFailure(env, id, error);
  }
}

/** Of a connection, a time limit or a clash with another transaction: it may not happen again. */
function isPassing(error: unknown): boolean {
  if (error instanceof TenantTxAbortedError) return true;
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  if (name === 'DbCheckError') return true;
  return typeof code === 'string' && /^(40001|40P01|55P03|57014|57P0[123]|08...|53...)$/.test(code);
}

/**
 * After an execution that committed nothing. The row says first: another execution may have run it
 * meanwhile. A passing failure leaves it approved, for `recoverPending`, a few times.
 */
async function afterFailure(env: Env, id: string, error: unknown): Promise<ExecutionResult> {
  return env.db.withTenantTx(env.ctx, async (tx) => {
    const p = await loadProposal(tx, id);
    if (p === undefined) return refused('not_found');
    if (p.state !== 'approved') return settled(p);
    const attempts = p.attempts + 1;
    const passing = isPassing(error) && attempts < MAX_EXECUTIONS;
    const result = passing ? PENDING : failed('execution_error');
    await setState(tx, id, passing ? 'approved' : 'failed', {
      attempts,
      reason: passing ? null : 'execution_error',
    });
    await insertStep(env, tx, recoveryStep(env, p), {
      outcome: result,
      proposalId: id,
      detail: describeError(error),
    });
    return result;
  });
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
const timeoutOf = (env: Env): number => env.external.timeoutMs ?? DEFAULT_TIMEOUT_MS;
/** A lease holds several requests: one send, its look-up and room between them. */
const leaseMs = (env: Env): number => timeoutOf(env) * 4;
/** Keys of a service are shared by all tenants, and a header holds plain characters only. */
export const serviceKey = (tenantId: string, idempotencyKey: string): string =>
  hashOf([tenantId, idempotencyKey]);
const newLease = (env: Env) => ({
  lease_token: randomUUID(),
  lease_until: new Date(env.clock.now().getTime() + leaseMs(env)),
});

/** The row, locked, if the intent is still this sender's. */
async function held(tx: TenantTx, id: string, token: string, env: Env) {
  const p = await loadProposal(tx, id);
  // The token stays in the row when the proposal leaves `executing`: both are asked, so that a
  // settled proposal is never written again.
  const mine = p?.state === 'executing' && env.rules.holds(p.lease_token, token);
  return { p, mine };
}

interface Permit {
  readonly message: Message;
  readonly key: string;
  readonly until: Date;
  /** No send was permitted before this one. */
  readonly first: boolean;
}

/**
 * The right to one request: the state, the token and lease time enough for the whole send, then the
 * lease renewed and the send counted. With `recheck` everything an execution needs must hold as the
 * rows are now; where it does not, the answer is what became of the proposal.
 */
async function permit(
  env: Env,
  id: string,
  token: string,
  recheck: boolean,
  message: Message | null,
): Promise<Permit | ExecutionResult> {
  return env.db.withTenantTx(env.ctx, async (tx) => {
    const { p, mine } = await held(tx, id, token, env);
    if (p === undefined) return refused('not_found');
    if (!mine || p.lease_until === null) return settled(p);
    let present = message;
    if (recheck) {
      const checked = await check(env, tx, p);
      const why = typeof checked === 'string' ? checked : stale(env, p, checked) ? 'stale' : null;
      if (why !== null || typeof checked === 'string') {
        // Only where nothing was ever sent is it known that nothing happened.
        if (p.sends > 0) return finish(tx, p, UNKNOWN);
        await releaseKey(tx, p);
        return finish(tx, p, failed(why ?? 'failed'));
      }
      present = messageOf(checked.prepared);
    }
    // After the locks above: time has passed.
    const left = p.lease_until.getTime() - env.clock.now().getTime();
    if (present === null || !env.rules.leaseLeft(left, timeoutOf(env) * 2)) return PENDING;
    const until = new Date(env.clock.now().getTime() + leaseMs(env));
    await setState(tx, id, 'executing', { lease_until: until, sends: p.sends + 1 });
    return {
      message: present,
      key: serviceKey(env.ctx.tenantId, p.idempotency_key),
      until,
      first: env.rules.firstSend(p.sends),
    };
  });
}

/** Stores what is known after a send, for the holder of the intent alone. */
async function storeDelivery(
  env: Env,
  id: string,
  token: string,
  delivery: Delivery,
): Promise<ExecutionResult> {
  return env.db.withTenantTx(env.ctx, async (tx) => {
    const { p, mine } = await held(tx, id, token, env);
    if (p === undefined) return refused('not_found');
    if (!mine) return settled(p);
    if (delivery.known === 'done') {
      await storeKeyResult(tx, p, delivery.result);
      return finish(tx, p, executed(delivery.result));
    }
    if (delivery.known === 'refused') {
      // Nothing happened, so the key is free again.
      await releaseKey(tx, p);
      return finish(tx, p, failed('refused_by_service'));
    }
    // The key stays: something may have happened under it.
    return finish(tx, p, UNKNOWN);
  });
}

/**
 * The requests of one claim. An idempotent endpoint is asked again with the same key; a queryable
 * one is asked what happened; an unsafe one gets one try. A refusal proves that nothing happened
 * only of the first send ever.
 */
async function send(
  env: Env,
  id: string,
  token: string,
  endpoint: ExternalEndpoint,
  recheck: boolean,
  message: Message | null = null,
): Promise<ExecutionResult> {
  let delivery: Delivery = { known: 'nothing' };
  let key = '';
  const attempts = endpoint === 'idempotent' ? ATTEMPTS : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const permitted = await permit(env, id, token, recheck, message);
    if ('status' in permitted) return permitted;
    key = permitted.key;
    await at(env, 'external:sending');
    // The request ends before the lease does, or it does not start.
    const left = permitted.until.getTime() - env.clock.now().getTime() - timeoutOf(env);
    if (left <= 0) return PENDING;
    const answer = await post(
      env.external,
      endpoint,
      key,
      permitted.message,
      Math.min(timeoutOf(env), left),
    );
    delivery = answer.known === 'refused' && !permitted.first ? { known: 'nothing' } : answer;
    if (answer.known !== 'nothing') break;
  }
  if (endpoint === 'queryable' && delivery.known === 'nothing') {
    const seen = await lookUp(env.external, key);
    if (seen?.found === true) delivery = { known: 'done', result: seen.result };
  }
  await at(env, 'external:sent');
  const result = await storeDelivery(env, id, token, delivery);
  await at(env, 'external:stored');
  return result;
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
    const owned = await heldBy(tx, claim);
    if (owned !== null) return { done: await finish(tx, p, owned) };
    if (stale(env, p, checked)) {
      await releaseKey(tx, p);
      return { done: await finish(tx, p, failed('stale')) };
    }
    const lease = newLease(env);
    await setState(tx, id, 'executing', { endpoint: env.external.endpoint, sends: 0, ...lease });
    return { token: lease.lease_token, message: messageOf(checked.prepared) };
  });
  if ('done' in intent) return intent.done;
  await at(env, 'external:intentStored');
  return send(env, id, intent.token, env.external.endpoint, false, intent.message);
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
    if (p?.state !== 'executing' || p.lease_until === null) return null;
    // "Not found" of a queryable service is trusted only one full request after the lease: the
    // last request of the sender has had that long to arrive.
    const grace = p.endpoint === 'queryable' ? timeoutOf(env) : 0;
    const givenUp = new Date(p.lease_until.getTime() + grace);
    if (!env.rules.abandoned(givenUp, env.clock.now())) return null;
    const lease = newLease(env);
    await setState(tx, id, 'executing', lease);
    return { p, token: lease.lease_token };
  });
  if (claimed === null) return PENDING;
  const { p, token } = claimed;
  const endpoint = p.endpoint ?? 'unsafe';
  await at(env, 'external:claimed');
  if (endpoint === 'unsafe') return storeDelivery(env, id, token, { known: 'nothing' });
  if (endpoint === 'queryable') {
    const seen = await lookUp(env.external, serviceKey(env.ctx.tenantId, p.idempotency_key));
    if (seen === null) {
      // A service that never answers would hold the intent for ever: once the approval has
      // expired (and the grace above has passed) it is settled as unknown, its key kept.
      if (env.rules.unexpired(p.expires_at, env.clock.now())) return PENDING;
      return storeDelivery(env, id, token, { known: 'nothing' });
    }
    if (seen.found) return storeDelivery(env, id, token, { known: 'done', result: seen.result });
  }
  // Sending is a new effect: it needs everything an execution needs, as the rows are now.
  return send(env, id, token, endpoint, true);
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
    // Why a proposal could not be settled: for the record, never for the caller.
    let detail: string | null = null;
    const failure = (why: string) => {
      detail = why;
    };
    const result =
      state === 'approved'
        ? await executeOrLeave(env, id, failure)
        : await recoverIntent(env, id).catch((error: unknown) => {
            if (isCrash(error)) throw error;
            failure(describeError(error));
            return PENDING;
          });
    recovered.push({ proposalId: id, result });
    await recorded(env, async () => {
      await env.db.withTenantTx(env.ctx, async (tx) => {
        const p = await loadProposal(tx, id, false);
        if (p === undefined) return;
        await insertStep(env, tx, recoveryStep(env, p), {
          outcome: result,
          proposalId: id,
          detail,
        });
      });
    });
    env.record.event('proposal_recovered', { proposalId: id, status: result.status });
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
    env.record.event(`proposal_${action}`, {
      proposalId: request.proposalId,
      status: result.status,
      ...(result.status === 'refused' ? { reason: result.reason } : {}),
    });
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
        if (!matches(env, p, prepared)) {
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
