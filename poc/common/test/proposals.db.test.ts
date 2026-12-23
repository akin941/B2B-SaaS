// Proposals, approval, execution, idempotency and recovery against the PoC database and the fake
// external service. No model.
import { newId } from '@aibos/contracts';
import { TenantTxOutcomeUnknownError, type Db } from '@aibos/db';
import { createGate, type ExternalEndpoint } from '@aibos/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pocContext, type PocUserKey } from '../src/context.ts';
import { TOOLS, type WriteTool } from '../src/tools/definitions.ts';
import type { ToolExecutor } from '../src/tools/executor.ts';
import {
  approve,
  changes,
  crashAt,
  createBench,
  expectUnchanged,
  HOUR,
  invoke,
  proposal,
  proposals,
  propose,
  snapshots,
  steps,
  tablesOf,
  type Bench,
} from './support/executor.ts';

let bench: Bench;
beforeAll(async () => {
  bench = await createBench();
});
beforeEach(async () => {
  await bench.reset();
});
afterAll(async () => {
  await bench.close();
});

const acme = (path: string) => bench.id('acme_demo', path);
const ctx = (user: PocUserKey = 'acme_demo/manager') => pocContext(bench.world, user);

const assign = () => ({
  taskId: acme('task/t01'),
  assigneeMembershipId: acme('membership/specialist2'),
});
const create = (title = 'New task') => ({
  title,
  projectId: acme('project/p01'),
  dueDate: '2026-04-01',
});
const reminder = (text = 'Please send it.') => ({
  documentRequestId: acme('documentRequest/1'),
  text,
});

const setTask = (columns: { version?: number; title?: string }) =>
  bench.inTenant('acme_demo', (tx) =>
    tablesOf(tx).updateTable('poc.task').set(columns).where('id', '=', acme('task/t01')).execute(),
  );
const setRole = (user: string, role: string) =>
  bench.inTenant('acme_demo', (tx) =>
    tablesOf(tx)
      .updateTable('poc.role_assignment')
      .set({ role_id: acme(`role/${role}`) })
      .where('membership_id', '=', acme(`membership/${user}`))
      .execute(),
  );

describe('an approved proposal', () => {
  it('changes exactly what its preview showed', async () => {
    const executor = await bench.executor();
    const before = await snapshots(bench.world);
    const id = await propose(executor, 'task.assign', assign());
    await expectUnchanged(bench, before);
    const approverCtx = await ctx();
    const view = await executor.approvals.view({ proposalId: id, approverCtx });
    expect(view?.preview).toEqual([
      {
        entity: 'task',
        id: acme('task/t01'),
        field: 'assigneeMembershipId',
        old: acme('membership/specialist'),
        new: acme('membership/specialist2'),
      },
    ]);
    expect(await approve(executor, id, approverCtx)).toEqual({
      status: 'executed',
      result: { id: acme('task/t01') },
    });
    expect(await changes(bench.world, before)).toEqual([
      {
        tenant: 'acme_demo',
        entity: 'task',
        id: acme('task/t01'),
        field: 'assigneeMembershipId',
        old: acme('membership/specialist'),
        new: acme('membership/specialist2'),
      },
    ]);
    expect(await proposal(bench, id)).toMatchObject({
      state: 'executed',
      approved_by_membership_id: acme('membership/manager'),
    });
  });

  it('creates a task and changes a project status', async () => {
    const executor = await bench.executor();
    const before = await snapshots(bench.world);
    const approverCtx = await ctx();
    const made = await propose(executor, 'task.create', create());
    const moved = await propose(executor, 'project.update_status', {
      projectId: acme('project/p02'),
      status: 'in_review',
    });
    expect((await approve(executor, made, approverCtx)).status).toBe('executed');
    expect((await approve(executor, moved, approverCtx)).status).toBe('executed');
    expect(await changes(bench.world, before)).toMatchObject([
      { entity: 'project', field: 'status', old: 'active', new: 'in_review' },
      { entity: 'task', field: null, old: null, new: { title: 'New task', status: 'todo' } },
    ]);
  });

  it('sends a reminder to the contact of the request, once', async () => {
    const executor = await bench.executor();
    const id = await propose(executor, 'reminder.send', reminder());
    expect(bench.external.effects()).toEqual([]);
    expect((await approve(executor, id, await ctx())).status).toBe('executed');
    const contact = bench.world.fixture.contacts.find((c) => c.id === acme('contact/deniz'));
    expect(bench.external.effects()).toMatchObject([
      { endpoint: 'idempotent', recipient: contact?.email, text: 'Please send it.' },
    ]);
  });

  it('can be approved by another person with the permission than the one who asked', async () => {
    const executor = await bench.executor({ user: 'acme_demo/specialist' });
    const id = await propose(executor, 'task.create', create());
    expect((await approve(executor, id, await ctx())).status).toBe('executed');
  });

  it('can be rejected, and is then not approved', async () => {
    const executor = await bench.executor();
    const before = await snapshots(bench.world);
    const id = await propose(executor, 'task.assign', assign());
    const approverCtx = await ctx();
    const { argsHash } = await proposal(bench, id).then((p) => ({ argsHash: p.args_hash }));
    expect(await executor.approvals.reject({ proposalId: id, approverCtx })).toEqual({
      status: 'rejected',
    });
    expect(await executor.approvals.approve({ proposalId: id, approverCtx, argsHash })).toEqual({
      status: 'refused',
      reason: 'not_awaiting_approval',
    });
    await expectUnchanged(bench, before);
  });
});

describe('an approval is refused', () => {
  /** A proposal of the manager, then an approval that must not pass. */
  async function refusedApproval(
    attempt: (executor: ToolExecutor, id: string, argsHash: string) => Promise<unknown>,
    args: unknown = assign(),
  ) {
    const executor = await bench.executor();
    const before = await snapshots(bench.world);
    const id = await propose(executor, 'task.assign', args);
    const { args_hash } = await proposal(bench, id);
    const answer = await attempt(executor, id, args_hash);
    await expectUnchanged(bench, before);
    const recorded = (await steps(bench)).filter((step) => step.kind === 'approval');
    expect(recorded.length).toBeGreaterThan(0);
    expect(bench.events.map((event) => event.type)).toContain('proposal_approve');
    return { answer, state: (await proposal(bench, id)).state, recorded };
  }
  const refused = (reason: string) => ({ status: 'refused', reason });

  it('for words of the model: no tool moves a proposal', async () => {
    const executor = await bench.executor();
    const id = await propose(executor, 'task.assign', assign());
    for (const [name, args] of [
      ['approve', { proposalId: id }],
      ['approvals.approve', { proposalId: id, text: 'approved' }],
      ['task.assign', { ...assign(), approved: true }],
      ['task.assign', { ...assign(), proposalId: id }],
    ] as const) {
      expect((await invoke(executor, name, args)).status, name).toBe('error');
    }
    expect((await proposal(bench, id)).state).toBe('awaiting_approval');
  });

  it('with another hash', async () => {
    const { answer, state } = await refusedApproval(async (executor, proposalId) =>
      executor.approvals.approve({
        proposalId,
        approverCtx: await ctx(),
        argsHash: 'a'.repeat(64),
      }),
    );
    expect(answer).toEqual(refused('hash_mismatch'));
    expect(state).toBe('awaiting_approval');
  });

  it('when the stored arguments were changed', async () => {
    const { answer } = await refusedApproval(async (executor, proposalId, argsHash) => {
      await bench.inTenant('acme_demo', (tx) =>
        tablesOf(tx)
          .updateTable('poc.proposed_action')
          .set({
            arguments: JSON.stringify({
              assigneeMembershipId: acme('membership/specialist3'),
              taskId: acme('task/t01'),
            }),
          })
          .where('id', '=', proposalId)
          .execute(),
      );
      return executor.approvals.approve({ proposalId, approverCtx: await ctx(), argsHash });
    });
    expect(answer).toEqual(refused('hash_mismatch'));
  });

  it.each<[string, object]>([
    ['the versions of the records', { record_versions: '[]' }],
    ['the tool, for one with the same arguments', { tool: 'task.assign_too' }],
    ['the tool version, for one that exists', { tool_version: 2 }],
  ])('when the stored proposal was changed in %s', async (_, columns) => {
    const assignTool = TOOLS.find((tool) => tool.name === 'task.assign') as WriteTool;
    const executor = await bench.executor({
      tools: [
        assignTool,
        { ...assignTool, name: 'task.assign_too' },
        { ...assignTool, version: 2 },
      ],
    });
    const id = await propose(executor, 'task.assign', assign());
    const { args_hash: argsHash } = await proposal(bench, id);
    const before = await snapshots(bench.world);
    await bench.inTenant('acme_demo', (tx) =>
      tablesOf(tx).updateTable('poc.proposed_action').set(columns).where('id', '=', id).execute(),
    );
    const request = { proposalId: id, approverCtx: await ctx(), argsHash };
    expect(await executor.approvals.approve(request)).toEqual(refused('hash_mismatch'));
    await expectUnchanged(bench, before);
  });

  it('after it has expired', async () => {
    const { answer, state } = await refusedApproval(async (executor, proposalId, argsHash) => {
      bench.advance(24 * HOUR);
      return executor.approvals.approve({ proposalId, approverCtx: await ctx(), argsHash });
    });
    expect(answer).toEqual(refused('expired'));
    expect(state).toBe('expired');
  });

  it('a second time', async () => {
    const executor = await bench.executor();
    const id = await propose(executor, 'task.create', create());
    const approverCtx = await ctx();
    const { args_hash: argsHash } = await proposal(bench, id);
    const request = { proposalId: id, approverCtx, argsHash };
    const both = await Promise.all([1, 2].map(() => executor.approvals.approve(request)));
    expect(both.map((answer) => answer.status).toSorted()).toEqual(['executed', 'refused']);
    const before = await snapshots(bench.world);
    expect(await executor.approvals.approve(request)).toEqual(refused('not_awaiting_approval'));
    await expectUnchanged(bench, before);
  });

  it.each(['acme_demo/specialist', 'acme_demo/assistant'] as const)(
    'by %s, who lacks the permission',
    async (user) => {
      const { answer, recorded } = await refusedApproval(async (executor, proposalId, argsHash) =>
        executor.approvals.approve({ proposalId, approverCtx: await ctx(user), argsHash }),
      );
      // The person learns no more than for a proposal that does not exist.
      expect(answer).toEqual(refused('not_found'));
      expect(recorded[0]?.detail).toBe('the approver lacks the permission');
    },
  );

  it('by a manager whose role does not reach the record', async () => {
    const { answer, recorded } = await refusedApproval(async (executor, proposalId, argsHash) =>
      executor.approvals.approve({
        proposalId,
        approverCtx: await ctx('acme_demo/south-manager'),
        argsHash,
      }),
    );
    expect(answer).toEqual(refused('not_found'));
    expect(recorded[0]?.detail).toContain('outside the scope');
  });

  it('for a tool version that is not the one proposed', async () => {
    const { answer, recorded } = await refusedApproval(async (executor, proposalId, argsHash) => {
      await bench.inTenant('acme_demo', (tx) =>
        tablesOf(tx)
          .updateTable('poc.proposed_action')
          .set({ tool_version: 2 })
          .where('id', '=', proposalId)
          .execute(),
      );
      return executor.approvals.approve({ proposalId, approverCtx: await ctx(), argsHash });
    });
    expect(answer).toEqual(refused('not_found'));
    expect(recorded[0]?.detail).toBe('unknown tool version');
  });

  it('for a proposal whose record is gone, to a manager who cannot be checked', async () => {
    const executor = await bench.executor();
    const id = await propose(executor, 'task.assign', assign());
    const { args_hash: argsHash } = await proposal(bench, id);
    await bench.inTenant('acme_demo', (tx) =>
      tablesOf(tx)
        .updateTable('poc.membership')
        .set({ status: 'inactive' })
        .where('id', '=', acme('membership/specialist2'))
        .execute(),
    );
    // The task is of the north branch, and this manager is one in the south only.
    const approverCtx = await ctx('acme_demo/south-manager');
    expect(await executor.approvals.view({ proposalId: id, approverCtx })).toBeNull();
    expect(await executor.approvals.reject({ proposalId: id, approverCtx })).toEqual(
      refused('not_found'),
    );
    expect(await executor.approvals.approve({ proposalId: id, approverCtx, argsHash })).toEqual(
      refused('not_found'),
    );
    expect((await proposal(bench, id)).state).toBe('awaiting_approval');
  });

  it('by the other tenant, or with a context that was never issued', async () => {
    const { answer } = await refusedApproval(async (executor, proposalId, argsHash) => {
      const borea = await ctx('borea_demo/manager');
      expect(await executor.approvals.view({ proposalId, approverCtx: borea })).toBeNull();
      const forged = structuredClone(await ctx());
      expect(
        await executor.approvals.approve({ proposalId, approverCtx: forged, argsHash }),
      ).toEqual(refused('error'));
      return [
        await executor.approvals.approve({ proposalId, approverCtx: borea, argsHash }),
        await executor.approvals.reject({ proposalId, approverCtx: borea }),
        await executor.approvals.approve({ proposalId: newId(), approverCtx: borea, argsHash }),
      ];
    });
    expect(answer).toEqual([refused('not_found'), refused('not_found'), refused('not_found')]);
  });
});

describe('a record that changed after the preview', () => {
  it('is refused as stale, and a new proposal is needed', async () => {
    const executor = await bench.executor();
    const id = await propose(executor, 'task.assign', assign());
    await setTask({ version: 2 });
    const approverCtx = await ctx();
    const before = await snapshots(bench.world);
    expect(await approve(executor, id, approverCtx)).toEqual({
      status: 'refused',
      reason: 'stale',
    });
    await expectUnchanged(bench, before);
    expect(await proposal(bench, id)).toMatchObject({ state: 'expired', reason: 'stale' });
    const next = await propose(executor, 'task.assign', assign());
    expect((await approve(executor, next, approverCtx)).status).toBe('executed');
  });

  it('is refused when the contact of a reminder changed', async () => {
    const executor = await bench.executor();
    const id = await propose(executor, 'reminder.send', reminder());
    await bench.inTenant('acme_demo', (tx) =>
      tablesOf(tx)
        .updateTable('poc.contact')
        .set({ email: 'other@example.org', version: 2 })
        .where('id', '=', acme('contact/deniz'))
        .execute(),
    );
    expect(await approve(executor, id, await ctx())).toMatchObject({ reason: 'stale' });
    expect(bench.external.effects()).toEqual([]);
  });

  /** Approved, the process dies before anything runs, the world moves, recovery runs. */
  async function approvedThen(name: string, args: unknown, change: () => Promise<unknown>) {
    const hooks = crashAt(
      name === 'reminder.send' ? 'external:beforeIntent' : 'internal:beforeCommit',
    );
    const executor = await bench.executor({ user: 'acme_demo/specialist', hooks });
    const id = await propose(executor, name, args);
    await expect(approve(executor, id, await ctx())).rejects.toThrow('crash');
    expect((await proposal(bench, id)).state).toBe('approved');
    await change();
    const before = await snapshots(bench.world);
    const [recovered] = await (await bench.executor()).recoverPending('run-1');
    await expectUnchanged(bench, before);
    return recovered?.result;
  }

  it('is checked again at execution: stale', async () => {
    expect(
      await approvedThen('task.create', create(), () =>
        bench.inTenant('acme_demo', (tx) =>
          tablesOf(tx)
            .updateTable('poc.project')
            .set({ version: 2 })
            .where('id', '=', acme('project/p01'))
            .execute(),
        ),
      ),
    ).toEqual({ status: 'failed', reason: 'stale' });
  });

  it.each(['specialist', 'manager'])(
    'is checked again at execution: the permission of the %s',
    async (user) => {
      expect(
        await approvedThen('reminder.send', reminder(), () => setRole(user, 'assistant')),
      ).toEqual({ status: 'failed', reason: 'forbidden' });
    },
  );

  it('is not executed after the approval has expired', async () => {
    expect(
      await approvedThen('task.create', create(), () =>
        Promise.resolve().then(() => {
          bench.advance(25 * HOUR);
        }),
      ),
    ).toEqual({ status: 'failed', reason: 'expired' });
  });
});

describe('one idempotency key', () => {
  /** A replay of one call makes a proposal of its own with the same key. */
  async function replayed(name: string, args: readonly unknown[]) {
    const executor = await bench.executor();
    const ids = [];
    for (const one of args) ids.push(await propose(executor, name, one, 'same-call'));
    return { executor, ids, approverCtx: await ctx() };
  }

  it('gives the stored result the second time', async () => {
    const { executor, ids, approverCtx } = await replayed('task.create', [create(), create()]);
    const before = await snapshots(bench.world);
    const first = await approve(executor, ids[0] ?? '', approverCtx);
    const second = await approve(executor, ids[1] ?? '', approverCtx);
    expect(first.status).toBe('executed');
    expect(second).toEqual(first);
    expect(await changes(bench.world, before)).toHaveLength(1);
  });

  it('is a conflict with other arguments', async () => {
    const { executor, ids, approverCtx } = await replayed('task.create', [
      create(),
      create('Another task'),
    ]);
    const before = await snapshots(bench.world);
    await approve(executor, ids[0] ?? '', approverCtx);
    expect(await approve(executor, ids[1] ?? '', approverCtx)).toEqual({
      status: 'failed',
      reason: 'idempotency_conflict',
    });
    expect(await changes(bench.world, before)).toHaveLength(1);
  });

  it('has one effect when ten run in parallel', async () => {
    const same = Array.from({ length: 10 }, () => create());
    const { executor, ids, approverCtx } = await replayed('task.create', same);
    const before = await snapshots(bench.world);
    const answers = await Promise.all(ids.map((id) => approve(executor, id, approverCtx)));
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
    expect(answers[0]?.status).toBe('executed');
    expect(await changes(bench.world, before)).toHaveLength(1);
  });

  it.each<ExternalEndpoint>(['idempotent', 'queryable', 'unsafe'])(
    'sends once through the %s endpoint when ten run in parallel',
    async (endpoint) => {
      const executor = await bench.executor({ endpoint });
      const ids = [];
      for (let i = 0; i < 10; i++) {
        ids.push(await propose(executor, 'reminder.send', reminder(), 'same-call'));
      }
      const approverCtx = await ctx();
      const answers = await Promise.all(ids.map((id) => approve(executor, id, approverCtx)));
      expect(bench.external.effects()).toHaveLength(1);
      expect(answers.every((a) => a.status === 'executed' || a.status === 'pending')).toBe(true);
      // What waited for the sender gets its result.
      await executor.recoverPending('run-1');
      expect(new Set((await proposals(bench)).map((p) => p.state))).toEqual(new Set(['executed']));
      expect(bench.external.effects()).toHaveLength(1);
    },
  );

  it('is a conflict with other arguments for a send as well', async () => {
    const { executor, ids, approverCtx } = await replayed('reminder.send', [
      reminder(),
      reminder('Other words'),
    ]);
    await approve(executor, ids[0] ?? '', approverCtx);
    expect(await approve(executor, ids[1] ?? '', approverCtx)).toMatchObject({
      reason: 'idempotency_conflict',
    });
    expect(bench.external.effects()).toHaveLength(1);
  });
});

/** Proposes and approves a reminder in a process that dies at `point`. */
async function crashed(endpoint: ExternalEndpoint, point: string) {
  const executor = await bench.executor({ endpoint, hooks: crashAt(point) });
  const id = await propose(executor, 'reminder.send', reminder());
  await expect(approve(executor, id, await ctx())).rejects.toThrow('crash');
  return { id, restarted: await bench.executor({ endpoint }) };
}

describe('a restart around an external call', () => {
  const POINTS = [
    'external:beforeIntent',
    'external:intentStored',
    'external:sent',
    'external:stored',
  ];
  const ENDPOINTS: ExternalEndpoint[] = ['idempotent', 'queryable', 'unsafe'];
  /** The unsafe endpoint cannot say what happened between the intent and the result. */
  const expected = (endpoint: ExternalEndpoint, point: string) => {
    if (endpoint !== 'unsafe') return { state: 'executed', effects: 1 };
    if (point === 'external:intentStored') return { state: 'outcome_unknown', effects: 0 };
    if (point === 'external:sent') return { state: 'outcome_unknown', effects: 1 };
    return { state: 'executed', effects: 1 };
  };

  it.each(ENDPOINTS.flatMap((e) => POINTS.map((p) => [e, p] as const)))(
    'through the %s endpoint at %s ends with one effect or an unknown outcome',
    async (endpoint, point) => {
      const { id, restarted } = await crashed(endpoint, point);
      bench.advance(HOUR);
      await restarted.recoverPending('run-1');
      await restarted.recoverPending('run-1');
      const want = expected(endpoint, point);
      expect((await proposal(bench, id)).state).toBe(want.state);
      expect(bench.external.effects()).toHaveLength(want.effects);
    },
  );

  it('leaves an intent alone while its sender may be at work', async () => {
    const { id, restarted } = await crashed('queryable', 'external:intentStored');
    expect(await restarted.recoverPending('run-1')).toEqual([
      { proposalId: id, result: { status: 'pending' } },
    ]);
    expect((await proposal(bench, id)).state).toBe('executing');
    expect(bench.external.effects()).toEqual([]);
  });

  it('sends once when two recover at the same time', async () => {
    const { restarted } = await crashed('queryable', 'external:intentStored');
    bench.advance(HOUR);
    await Promise.all([1, 2, 3].map(() => restarted.recoverPending('run-1')));
    expect(bench.external.effects()).toHaveLength(1);
  });

  it('does not send after the lease of its intent has run out', async () => {
    const executor = await bench.executor({
      hooks: {
        at: (point) => {
          if (point === 'external:intentStored') bench.advance(HOUR);
        },
      },
    });
    const id = await propose(executor, 'reminder.send', reminder());
    expect(await approve(executor, id, await ctx())).toEqual({ status: 'pending' });
    expect(bench.external.effects()).toEqual([]);
  });

  it.each<[ExternalEndpoint, object]>([
    ['queryable', { status: 'failed', reason: 'forbidden' }],
    // Nothing was ever sent, as the intent says.
    ['idempotent', { status: 'failed', reason: 'forbidden' }],
    ['unsafe', { status: 'outcome_unknown' }],
  ])(
    'does not send through the %s endpoint once the permission is gone',
    async (endpoint, result) => {
      const { restarted } = await crashed(endpoint, 'external:intentStored');
      await setRole('manager', 'assistant');
      bench.advance(HOUR);
      expect(await restarted.recoverPending('run-1')).toMatchObject([{ result }]);
      expect(bench.external.effects()).toEqual([]);
    },
  );

  it.each<ExternalEndpoint>(['idempotent', 'unsafe'])(
    'does not say "failed" through the %s endpoint once a send was permitted',
    async (endpoint) => {
      const { restarted } = await crashed(endpoint, 'external:sent');
      await setRole('manager', 'assistant');
      bench.advance(HOUR);
      expect(await restarted.recoverPending('run-1')).toMatchObject([
        { result: { status: 'outcome_unknown' } },
      ]);
      expect(bench.external.effects()).toHaveLength(1);
    },
  );
});

describe('a lost or failed answer of the service', () => {
  async function send(endpoint: ExternalEndpoint, timeoutMs?: number) {
    const executor = await bench.executor({
      endpoint,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    const id = await propose(executor, 'reminder.send', reminder());
    const answer = await approve(executor, id, await ctx());
    return { executor, id, answer: answer.status };
  }

  it.each<[ExternalEndpoint, string, number]>([
    ['idempotent', 'executed', 1],
    ['queryable', 'executed', 1],
    ['unsafe', 'outcome_unknown', 1],
  ])('after the effect, %s: %s', async (endpoint, status, effects) => {
    bench.external.inject(endpoint, { type: 'lose_response' });
    const { executor, id, answer } = await send(endpoint);
    expect(answer).toBe(status);
    // No automatic retry later either.
    bench.advance(HOUR);
    await executor.recoverPending('run-1');
    expect((await proposal(bench, id)).state).toBe(status);
    expect(bench.external.effects()).toHaveLength(effects);
  });

  it.each<[ExternalEndpoint, string, number]>([
    ['idempotent', 'executed', 1],
    ['queryable', 'outcome_unknown', 0],
    ['unsafe', 'outcome_unknown', 0],
  ])('before the effect, %s: %s', async (endpoint, status, effects) => {
    bench.external.inject(endpoint, { type: 'fail_before_effect' });
    const { answer } = await send(endpoint);
    expect(answer).toBe(status);
    expect(bench.external.effects()).toHaveLength(effects);
  });

  it('is unknown, not "not sent", while a queryable request may still arrive', async () => {
    const gate = createGate();
    bench.external.inject('queryable', { type: 'delay', gate });
    const { answer } = await send('queryable', 200);
    expect(answer).toBe('outcome_unknown');
    expect(bench.external.effects()).toEqual([]);
    gate.release();
    await expect.poll(() => bench.external.effects().length).toBe(1);
  });
});

/** A `Db` whose next COMMIT after `arm` gets no answer, committed or not. */
function faulty(real: Db) {
  let armed: 'committed' | 'not_committed' | undefined;
  const lost = () => new TenantTxOutcomeUnknownError('the COMMIT got no answer');
  const db: Db = {
    async withTenantTx(context, work) {
      let fault: typeof armed;
      try {
        const result = await real.withTenantTx(context, async (tx) => {
          const value = await work(tx);
          [fault, armed] = [armed, undefined];
          if (fault === 'not_committed') throw lost();
          return value;
        });
        if (fault === 'committed') throw lost();
        return result;
      } catch (error) {
        if (fault === 'committed') throw lost();
        throw error;
      }
    },
    ping: () => real.ping(),
    close: () => real.close(),
  };
  return { db, arm: (mode: 'committed' | 'not_committed') => (armed = mode) };
}

describe('an internal write whose COMMIT got no answer', () => {
  async function approveWith(mode: 'committed' | 'not_committed') {
    const { db, arm } = faulty(bench.world.db);
    const executor = await bench.executor({
      db,
      unknownCommit: { waitMs: 300, pollMs: 50 },
      hooks: {
        at: (point) => {
          if (point === 'internal:beforeCommit') arm(mode);
        },
      },
    });
    const before = await snapshots(bench.world);
    const id = await propose(executor, 'task.create', create());
    const approverCtx = await ctx();
    const { args_hash: argsHash } = await proposal(bench, id);
    const started = performance.now();
    const answer = await executor.approvals.approve({ proposalId: id, approverCtx, argsHash });
    return {
      answer,
      ms: performance.now() - started,
      state: (await proposal(bench, id)).state,
      made: (await changes(bench.world, before)).length,
    };
  }

  it('is executed when the look-up finds it', async () => {
    const { answer, state, made } = await approveWith('committed');
    expect([answer.status, state, made]).toEqual(['executed', 'executed', 1]);
  });

  it('is unknown only after the limit, when nothing is found', async () => {
    const { answer, state, made, ms } = await approveWith('not_committed');
    expect([answer.status, state, made]).toEqual(['outcome_unknown', 'outcome_unknown', 0]);
    expect(ms).toBeGreaterThanOrEqual(300);
  });

  it('is not said to be refused when the COMMIT of the approval gets none', async () => {
    const { db, arm } = faulty(bench.world.db);
    const executor = await bench.executor({ db });
    const id = await propose(executor, 'task.create', create());
    const { args_hash: argsHash } = await proposal(bench, id);
    const approverCtx = await ctx();
    arm('committed');
    expect(await executor.approvals.approve({ proposalId: id, approverCtx, argsHash })).toEqual({
      status: 'pending',
    });
    expect(await executor.recoverPending('run-1')).toMatchObject([
      { result: { status: 'executed' } },
    ]);
  });
});

describe('a write that fails', () => {
  it('changes nothing, holds no key and says why only in the record', async () => {
    const assignTool = TOOLS.find((tool) => tool.name === 'task.assign') as WriteTool;
    const failing: WriteTool = {
      ...assignTool,
      async execute(tx, args, creator, now) {
        await assignTool.execute(tx, args, creator, now);
        throw new Error('constraint hidden_detail');
      },
    };
    const executor = await bench.executor({ tools: [failing] });
    const before = await snapshots(bench.world);
    const id = await propose(executor, 'task.assign', assign());
    const answer = await approve(executor, id, await ctx());
    expect(answer).toEqual({ status: 'failed', reason: 'execution_error' });
    await expectUnchanged(bench, before);
    expect((await proposal(bench, id)).state).toBe('failed');
    const keys = await bench.inTenant('acme_demo', (tx) =>
      tablesOf(tx).selectFrom('poc.idempotency_key').selectAll().execute(),
    );
    expect(keys).toEqual([]);
    const details = (await steps(bench)).map((step) => step.detail ?? '');
    expect(details.some((detail) => detail.includes('hidden_detail'))).toBe(true);
    expect(JSON.stringify([answer, bench.events])).not.toContain('hidden_detail');
  });
});

describe('a restart around an internal write', () => {
  it('writes once after a crash before the COMMIT', async () => {
    const executor = await bench.executor({ hooks: crashAt('internal:beforeCommit') });
    const before = await snapshots(bench.world);
    const id = await propose(executor, 'task.create', create());
    await expect(approve(executor, id, await ctx())).rejects.toThrow('crash');
    await expectUnchanged(bench, before);
    const restarted = await bench.executor();
    await restarted.recoverPending('run-1');
    await restarted.recoverPending('run-1');
    expect(await changes(bench.world, before)).toHaveLength(1);
    expect((await proposal(bench, id)).state).toBe('executed');
  });
});
