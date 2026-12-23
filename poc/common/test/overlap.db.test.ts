// Two processes that really overlap: a third connection holds a lock, and the test goes on only
// once the others are seen waiting for it.
import type { TenantContext } from '@aibos/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pocContext, type PocUserKey } from '../src/context.ts';
import type { ToolExecutor } from '../src/tools/executor.ts';
import {
  approve,
  changes,
  crashAt,
  createBench,
  expectUnchanged,
  invoke,
  proposal,
  proposals,
  propose,
  snapshots,
  steps,
  tablesOf,
  type Bench,
} from './support/executor.ts';
import { holder, type Holder } from './support/overlap.ts';

let bench: Bench;
let third: Holder;
beforeAll(async () => {
  bench = await createBench();
});
beforeEach(async () => {
  await bench.reset();
  third = await holder(bench.world);
});
afterEach(async () => {
  await third.release();
});
afterAll(async () => {
  await bench.close();
});

const acme = (path: string) => bench.id('acme_demo', path);
const ctx = (user: PocUserKey = 'acme_demo/manager'): Promise<TenantContext> =>
  pocContext(bench.world, user);
const assign = (task = 't01', member = 'specialist2') => ({
  taskId: acme(`task/${task}`),
  assigneeMembershipId: acme(`membership/${member}`),
});
const lockTask = () =>
  third.query('SELECT 1 FROM poc.task WHERE id = $1 FOR UPDATE', [acme('task/t01')]);
/** Until `count` wait for a lock, or `work` ends without ever waiting. */
const blockedOr = (count: number, work: Promise<unknown>) =>
  Promise.race([third.waiting(count), work]);

/** An approved write whose process died before the COMMIT of its execution. */
async function approvedOnly(
  name: string,
  args: unknown,
  who: { creator?: PocUserKey; approver?: PocUserKey } = {},
): Promise<{ id: string; restarted: () => Promise<ToolExecutor> }> {
  const executor = await bench.executor({
    user: who.creator ?? 'acme_demo/manager',
    hooks: crashAt('internal:beforeCommit'),
  });
  const id = await propose(executor, name, args);
  await expect(approve(executor, id, await ctx(who.approver))).rejects.toThrow('crash');
  expect((await proposal(bench, id)).state).toBe('approved');
  return {
    id,
    restarted: () => bench.executor({ user: who.creator ?? 'acme_demo/manager' }),
  };
}

const assigneeOfFirstTask = () =>
  bench.inTenant('acme_demo', async (tx) => {
    const task = await tablesOf(tx)
      .selectFrom('poc.task')
      .select('assignee_membership_id')
      .where('id', '=', acme('task/t01'))
      .executeTakeFirstOrThrow();
    return task.assignee_membership_id;
  });

describe('a decision that overlaps another', () => {
  it('leaves a rejection nothing to do while an approval holds the proposal', async () => {
    const executor = await bench.executor();
    const id = await propose(executor, 'task.assign', assign());
    const approverCtx = await ctx();
    const { args_hash: argsHash } = await proposal(bench, id);
    await lockTask();
    const approval = executor.approvals.approve({ proposalId: id, approverCtx, argsHash });
    await third.waiting(1);
    const rejection = executor.approvals.reject({ proposalId: id, approverCtx });
    await third.waiting(2);
    await third.release();
    expect((await approval).status).toBe('executed');
    expect(await rejection).toEqual({ status: 'refused', reason: 'not_awaiting_approval' });
    expect((await proposal(bench, id)).state).toBe('executed');
  });
});

describe('an execution that overlaps a change', () => {
  it('waits for the record and finds it stale', async () => {
    const { restarted } = await approvedOnly('task.assign', assign());
    await third.query('UPDATE poc.task SET version = 2 WHERE id = $1', [acme('task/t01')]);
    const recovery = (await restarted()).recoverPending('run-1');
    await blockedOr(1, recovery);
    await third.release();
    expect(await recovery).toMatchObject([{ result: { status: 'failed', reason: 'stale' } }]);
    expect(await assigneeOfFirstTask()).toBe(acme('membership/specialist'));
  });

  it('waits for the organization tree and finds the approver outside it', async () => {
    const { restarted } = await approvedOnly('task.assign', assign('t29', 'assistant2'), {
      approver: 'acme_demo/south-manager',
    });
    // The team of the task moves to the north, not yet committed.
    await third.query('UPDATE poc.org_node SET parent_id = $1 WHERE id = $2', [
      acme('orgNode/delivery'),
      acme('orgNode/delta'),
    ]);
    const recovery = (await restarted()).recoverPending('run-1');
    await blockedOr(1, recovery);
    await third.release();
    expect(await recovery).toMatchObject([{ result: { status: 'failed', reason: 'forbidden' } }]);
  });

  it('checks the scope of the approver as it is at execution', async () => {
    const create = { title: 'x', projectId: acme('project/p01'), dueDate: '2026-04-01' };
    const { restarted } = await approvedOnly('task.create', create, {
      creator: 'acme_demo/specialist',
    });
    await third.release();
    await bench.inTenant('acme_demo', (tx) =>
      tablesOf(tx)
        .updateTable('poc.role_assignment')
        .set({ org_node_id: acme('orgNode/south') })
        .where('membership_id', '=', acme('membership/manager'))
        .execute(),
    );
    const before = await snapshots(bench.world);
    expect(await (await restarted()).recoverPending('run-1')).toMatchObject([
      { result: { status: 'failed', reason: 'forbidden' } },
    ]);
    await expectUnchanged(bench, before);
  });
});

describe('the scope of the creator', () => {
  it('is what it is at execution', async () => {
    const create = { title: 'x', projectId: acme('project/p01'), dueDate: '2026-04-01' };
    const { restarted } = await approvedOnly('task.create', create, {
      creator: 'acme_demo/specialist',
    });
    await third.release();
    // The creator moves to another team; the approver sees the whole organization.
    await bench.inTenant('acme_demo', (tx) =>
      tablesOf(tx)
        .updateTable('poc.membership')
        .set({ home_node_id: acme('orgNode/boreal') })
        .where('id', '=', acme('membership/specialist'))
        .execute(),
    );
    const before = await snapshots(bench.world);
    expect(await (await restarted()).recoverPending('run-1')).toMatchObject([
      { result: { status: 'failed', reason: 'forbidden' } },
    ]);
    await expectUnchanged(bench, before);
  });
});

describe('two executions of one proposal', () => {
  it('answer alike when the one that waited fails after the other ran it', async () => {
    const { restarted } = await approvedOnly('task.assign', assign());
    const before = await snapshots(bench.world);
    await lockTask();
    const first = (await restarted()).recoverPending('run-1');
    await third.waiting(1);
    const second = (await restarted()).recoverPending('run-1');
    await third.waiting(2);
    await third.cancelWaiting('%proposed_action%');
    await third.release();
    for (const recovery of [first, second]) {
      expect(await recovery).toMatchObject([{ result: { status: 'executed' } }]);
    }
    expect(await changes(bench.world, before)).toHaveLength(1);
  });
});

describe('an execution that fails for a passing reason', () => {
  it('stays approved, is run by recovery, and is given up after three times', async () => {
    const { id, restarted } = await approvedOnly('task.assign', assign());
    const cancelled = async () => {
      const recovery = (await restarted()).recoverPending('run-1');
      await third.waiting(1);
      await third.cancelWaiting('%"poc"."task"%');
      const [recovered] = await recovery;
      return recovered?.result;
    };
    await lockTask();
    expect(await cancelled()).toEqual({ status: 'pending' });
    expect(await proposal(bench, id)).toMatchObject({ state: 'approved', attempts: 1 });
    expect(await cancelled()).toEqual({ status: 'pending' });
    expect(await cancelled()).toEqual({ status: 'failed', reason: 'execution_error' });
    expect(await proposal(bench, id)).toMatchObject({ state: 'failed', attempts: 3 });
  });

  it('runs once the reason has passed', async () => {
    const { id, restarted } = await approvedOnly('task.assign', assign());
    await lockTask();
    const recovery = (await restarted()).recoverPending('run-1');
    await third.waiting(1);
    await third.cancelWaiting('%"poc"."task"%');
    expect(await recovery).toMatchObject([{ result: { status: 'pending' } }]);
    await third.release();
    expect(await (await restarted()).recoverPending('run-1')).toMatchObject([
      { result: { status: 'executed' } },
    ]);
    expect((await proposal(bench, id)).state).toBe('executed');
  });
});

describe('an abort while a transaction runs', () => {
  const create = () => ({ title: 'x', projectId: acme('project/p01'), dueDate: '2026-04-01' });
  /** A call stopped in its transaction, aborted there; `end` decides how the wait ends. */
  async function abortedInside(end: () => Promise<void>) {
    const executor = await bench.executor();
    const controller = new AbortController();
    await third.query('LOCK TABLE poc.proposed_action IN EXCLUSIVE MODE');
    const call = executor.call('task.create', { callId: 'c', args: create() }, controller.signal);
    await third.waiting(1);
    controller.abort();
    await end();
    const outcome = await call;
    await third.release();
    const [step] = await steps(bench);
    return { outcome, step, made: (await proposals(bench)).length };
  }

  it('lets it finish, and the record says so', async () => {
    const { outcome, step, made } = await abortedInside(() => third.release());
    expect(outcome.status).toBe('needs_approval');
    expect(step).toMatchObject({ decision: 'needs_approval', result_status: 'not_run' });
    expect(made).toBe(1);
  });

  it('or rolls it back completely, and the record says that', async () => {
    const { outcome, step, made } = await abortedInside(() =>
      third.cancelWaiting('%proposed_action%'),
    );
    expect(outcome).toEqual({ status: 'error', message: 'internal_error', retryable: true });
    expect(step).toMatchObject({ decision: 'error', result_status: 'failed' });
    expect(made).toBe(0);
  });

  it('starts no further call', async () => {
    const executor = await bench.executor();
    await third.release();
    expect(await invoke(executor, 'project.list', {})).toMatchObject({ status: 'ok' });
    expect(
      await executor.call('project.list', { callId: 'd', args: {} }, AbortSignal.abort()),
    ).toMatchObject({ message: 'cancelled' });
  });
});
