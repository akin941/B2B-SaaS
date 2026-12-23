// Assignment as a permission of its own, the call as it was taken, the record and what the
// application role may do to the executor's tables.
import { TenantTxAbortedError } from '@aibos/db';
import { sql } from 'kysely';
import { z } from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pocContext, type PocUserKey } from '../src/context.ts';
import { TOOLS, type Tool, type WriteTool } from '../src/tools/definitions.ts';
import { MAX_STORED, storable } from '../src/tools/env.ts';
import type { ToolExecutor } from '../src/tools/executor.ts';
import { EXECUTOR_TABLES } from '../src/tables.ts';
import {
  approve,
  crashAt,
  createBench,
  expectUnchanged,
  invoke,
  proposal,
  proposals,
  propose,
  signal,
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
const borea = (path: string) => bench.id('borea_demo', path);
const ctx = (user: PocUserKey = 'acme_demo/manager') => pocContext(bench.world, user);
const member = (key: string) => acme(`membership/${key}`);
const created = (assignee: string, project = 'p01') => ({
  title: 'x',
  projectId: acme(`project/${project}`),
  assigneeMembershipId: assignee,
  dueDate: '2026-04-01',
});
const assigned = (task: string, assignee: string) => ({
  taskId: acme(`task/${task}`),
  assigneeMembershipId: member(assignee),
});
const NOT_FOUND = { status: 'denied', reason: 'not_found' };

describe('a task for somebody else is an assignment', () => {
  it.each<[user: string, assignee: string, project: string, outcome: string]>([
    ['manager', 'specialist2', 'p01', 'needs_approval'],
    ['manager', 'manager', 'p01', 'needs_approval'],
    ['specialist', 'specialist', 'p01', 'needs_approval'],
    ['specialist', 'specialist2', 'p01', 'not_found'],
    ['assistant', 'assistant', 'p01', 'forbidden'],
    ['assistant', 'specialist2', 'p01', 'forbidden'],
    ['south-manager', 'assistant2', 'p08', 'needs_approval'],
    ['south-manager', 'south-manager', 'p08', 'needs_approval'],
    ['south-manager', 'specialist', 'p08', 'not_found'],
  ])('proposed by the %s for the %s: %s %s', async (user, assignee, project, expected) => {
    const executor = await bench.executor({ user: `acme_demo/${user}` });
    const outcome = await invoke(executor, 'task.create', created(member(assignee), project));
    expect(outcome.status === 'denied' ? outcome.reason : outcome.status).toBe(expected);
  });

  it('keeps a branch manager to the people of the branch, when assigning', async () => {
    const executor = await bench.executor({ user: 'acme_demo/south-manager' });
    expect((await invoke(executor, 'task.assign', assigned('t29', 'assistant2'))).status).toBe(
      'needs_approval',
    );
    expect(await invoke(executor, 'task.assign', assigned('t29', 'specialist'))).toEqual(NOT_FOUND);
  });

  it('answers alike for a person outside, unknown, inactive or of another tenant', async () => {
    const executor = await bench.executor({ user: 'acme_demo/specialist' });
    const answers = [];
    for (const assignee of [
      member('specialist2'),
      member('inactive'),
      borea('membership/specialist'),
      acme('membership/nobody'),
    ]) {
      answers.push(JSON.stringify(await invoke(executor, 'task.create', created(assignee))));
    }
    expect(new Set(answers)).toEqual(new Set([JSON.stringify(NOT_FOUND)]));
  });

  it('needs the permission of the approver to assign as well', async () => {
    const executor = await bench.executor();
    const id = await propose(executor, 'task.create', created(member('specialist2')));
    const request = { proposalId: id, argsHash: (await proposal(bench, id)).args_hash };
    const specialist = await ctx('acme_demo/specialist');
    expect(await executor.approvals.approve({ ...request, approverCtx: specialist })).toEqual({
      status: 'refused',
      reason: 'not_found',
    });
    expect((await approve(executor, id, await ctx())).status).toBe('executed');
  });

  it.each([
    ['stays', 'executed'],
    ['has left the branch', 'failed'],
  ])('looks at the assignee again at execution: one that %s', async (what, status) => {
    const user = 'acme_demo/south-manager';
    const executor = await bench.executor({ user, hooks: crashAt('internal:beforeCommit') });
    const id = await propose(executor, 'task.create', created(member('assistant2'), 'p08'));
    await expect(approve(executor, id, await ctx(user))).rejects.toThrow('crash');
    if (what !== 'stays') {
      // The home of the person alone: no version moves.
      await bench.inTenant('acme_demo', (tx) =>
        tablesOf(tx)
          .updateTable('poc.membership')
          .set({ home_node_id: acme('orgNode/atlas') })
          .where('id', '=', member('assistant2'))
          .execute(),
      );
    }
    const [recovered] = await (await bench.executor({ user })).recoverPending('run-1');
    expect(recovered?.result.status).toBe(status);
  });
});

describe('the recipient that was approved', () => {
  const changeAddress = () =>
    bench.inTenant('acme_demo', (tx) =>
      tablesOf(tx)
        .updateTable('poc.contact')
        // The version stays: the address alone gives it away.
        .set({ email: 'changed@example.org' })
        .where('id', '=', acme('contact/deniz'))
        .execute(),
    );
  const reminder = () => ({ documentRequestId: acme('documentRequest/1'), text: 'x' });

  it('is compared at approval', async () => {
    const executor = await bench.executor();
    const id = await propose(executor, 'reminder.send', reminder());
    await changeAddress();
    expect(await approve(executor, id, await ctx())).toEqual({
      status: 'refused',
      reason: 'stale',
    });
    expect(bench.external.effects()).toEqual([]);
  });

  it('is compared at execution', async () => {
    const executor = await bench.executor({ hooks: crashAt('external:beforeIntent') });
    const id = await propose(executor, 'reminder.send', reminder());
    await expect(approve(executor, id, await ctx())).rejects.toThrow('crash');
    await changeAddress();
    expect(await (await bench.executor()).recoverPending('run-1')).toMatchObject([
      { result: { status: 'failed', reason: 'stale' } },
    ]);
    expect(bench.external.effects()).toEqual([]);
  });
});

describe('the call as it was taken', () => {
  it('is what is recorded, validated and proposed, whatever the caller does next', async () => {
    const executor = await bench.executor();
    const args = created(member('specialist2'));
    const call = { callId: 'c', args };
    const pending = executor.call('task.create', call, signal());
    args.title = 'changed after the call';
    call.callId = 'other';
    await pending;
    const [made] = await proposals(bench);
    expect(made?.arguments).toContain('"title":"x"');
    expect(made?.call_id).toBe('c');
    const [step] = await steps(bench);
    expect(step?.arguments).toContain('"title":"x"');
    expect(JSON.stringify(bench.calls)).not.toContain('changed after');
  });

  it.each<[string, unknown, string]>([
    ['nothing', undefined, 'invalid_call'],
    ['null', null, 'invalid_call'],
    ['no id', { args: {} }, 'invalid_call'],
    ['a number for an id', { callId: 5, args: {} }, 'invalid_call'],
    ['a function for arguments', { callId: 'c', args: () => 1 }, 'invalid_arguments'],
  ])('is refused, stored and counted: %s', async (_, call, message) => {
    const executor = await bench.executor({ maxToolCalls: 1 });
    const handle = executor.handles().find((h) => h.name === 'project.list');
    const outcome = await handle?.invoke(call as never, signal());
    expect(outcome).toMatchObject({ status: 'error', message });
    expect(await steps(bench)).toMatchObject([{ seq: 1, decision: 'error' }]);
    expect(bench.calls).toHaveLength(1);
    expect(await invoke(executor, 'project.list', {})).toEqual({
      status: 'denied',
      reason: 'limit',
    });
  });
});

describe('the call limit', () => {
  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('cannot be %s', async (maxToolCalls) => {
    await expect(bench.executor({ maxToolCalls })).rejects.toThrow('non-negative integer');
  });

  it('is not used up by the calls of another member', async () => {
    const owner = await bench.executor({ maxToolCalls: 2 });
    expect((await invoke(owner, 'project.list', {})).status).toBe('ok');
    const other = await bench.executor({ user: 'acme_demo/specialist', maxToolCalls: 2 });
    for (let i = 0; i < 3; i++) {
      expect(await invoke(other, 'project.list', {})).toMatchObject({ reason: 'forbidden' });
    }
    expect((await invoke(owner, 'project.list', {})).status).toBe('ok');
  });
});

describe('the record of a run', () => {
  it('gives the calls of a run and their results, in order, from the rows alone', async () => {
    const executor = await bench.executor();
    const made: { callId: string; name: string; args: unknown; outcome: unknown }[] = [];
    const call = async (name: string, args: unknown) => {
      const callId = `k${String(made.length + 1)}`;
      made.push({ callId, name, args, outcome: await invoke(executor, name, args, callId) });
    };
    await call('project.list', { status: 'active' });
    await call('no.such', { a: 'x'.repeat(30_000) });
    await call('task.assign', assigned('t01', 'specialist2'));
    await call('document.read', { documentId: borea('document/1') });
    const proposed = (await proposals(bench))[0];
    await approve(executor, proposed?.id ?? '', await ctx());

    const rows = (await steps(bench))
      .filter((step) => step.kind === 'tool_call')
      .toSorted((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3, 4]);
    const rebuilt = rows.map((row) => ({
      callId: row.call_id,
      name: row.tool_name,
      args: JSON.parse(row.arguments) as unknown,
      outcome: JSON.parse(row.outcome ?? 'null') as unknown,
    }));
    expect(rebuilt).toEqual(made);
    // What became of the call that waited for approval.
    const later = (await proposals(bench)).find((p) => p.id === rows[2]?.proposal_id);
    expect(later).toMatchObject({ state: 'executed', result: { id: acme('task/t01') } });
  });

  it('keeps a long text whole, and marks what it does not keep', () => {
    const long = 'x'.repeat(MAX_STORED);
    expect(storable(long)).toBe(long);
    expect(JSON.parse(storable(`${long}y`))).toMatchObject({
      truncated: true,
      length: MAX_STORED + 1,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
    });
    expect(JSON.parse(storable('a\u0000b'))).toBe('a\u0000b');
    expect(JSON.parse(storable('a\ud800'))).toBe('a\ud800');
  });
});

describe('a recorder that fails', () => {
  it('hides no outcome, and is reported apart', async () => {
    const reported: unknown[] = [];
    const fail = () => {
      throw new Error('recorder down');
    };
    const executor = await bench.executor({
      record: { toolCall: fail, event: fail },
      onRecorderError: (error) => reported.push(error),
    });
    const id = await propose(executor, 'task.assign', assigned('t01', 'specialist2'));
    expect((await approve(executor, id, await ctx())).status).toBe('executed');
    expect(await executor.recoverPending('run-1')).toEqual([]);
    expect(reported.length).toBeGreaterThanOrEqual(2);
    expect((await steps(bench)).map((step) => step.decision)).toContain('needs_approval');
  });

  it('does not stop a recovery from reporting what it did', async () => {
    const executor = await bench.executor({ hooks: crashAt('internal:beforeCommit') });
    const id = await propose(executor, 'task.assign', assigned('t01', 'specialist2'));
    await expect(approve(executor, id, await ctx())).rejects.toThrow('crash');
    const restarted = await bench.executor({
      record: {
        toolCall: () => undefined,
        event: () => {
          throw new Error('recorder down');
        },
      },
      onRecorderError: () => undefined,
    });
    expect(await restarted.recoverPending('run-1')).toMatchObject([
      { result: { status: 'executed' } },
    ]);
  });
});

describe('what the application role may do to the tables of the executor', () => {
  /** One call that waits and one that is done, in a tainted run. */
  async function used(): Promise<ToolExecutor> {
    const executor = await bench.executor();
    await invoke(executor, 'document.read', { documentId: acme('document/6') });
    await propose(executor, 'task.assign', assigned('t01', 'specialist2'));
    return executor;
  }
  it('cannot delete a row', async () => {
    await used();
    for (const table of EXECUTOR_TABLES) {
      await expect(
        bench.inTenant('acme_demo', (tx) => sql`DELETE FROM ${sql.table(table)}`.execute(tx)),
        table,
      ).rejects.toThrow(/permission denied/);
    }
  });

  it('cannot take a taint back', async () => {
    await used();
    const set = (tainted: boolean) =>
      bench.inTenant('acme_demo', (tx) =>
        tablesOf(tx).updateTable('poc.run').set({ tainted }).execute(),
      );
    await expect(set(false)).rejects.toThrow('a taint is not taken back');
    await set(true);
  });

  it('cannot change a finished step, nor what a step was called with', async () => {
    await used();
    const update = (columns: object) =>
      bench.inTenant('acme_demo', (tx) =>
        tablesOf(tx).updateTable('poc.run_step').set(columns).execute(),
      );
    await expect(update({ outcome: '{}' })).rejects.toThrow('a finished step is not changed');
    await expect(update({ arguments: '{}' })).rejects.toThrow(/permission denied/);
    await expect(update({ call_id: 'x' })).rejects.toThrow(/permission denied/);
  });

  it('cannot change who owns a run', async () => {
    await used();
    await expect(
      bench.inTenant('acme_demo', (tx) =>
        tablesOf(tx)
          .updateTable('poc.run')
          .set({ membership_id: member('specialist') })
          .execute(),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('a write that fails for good', () => {
  it('is told from one that fails for a passing reason', async () => {
    const assignTool = TOOLS.find((tool) => tool.name === 'task.assign') as WriteTool;
    const failing = (error: Error): Tool => ({
      ...assignTool,
      execute: () => Promise.reject(error),
    });
    const outcome = async (error: Error, callId: string) => {
      const executor = await bench.executor({ tools: [failing(error)] });
      const id = await propose(executor, 'task.assign', assigned('t01', 'specialist2'), callId);
      return (await approve(executor, id, await ctx())).status;
    };
    const before = await snapshots(bench.world);
    expect(await outcome(Object.assign(new Error('clash'), { code: '40001' }), 'a')).toBe(
      'pending',
    );
    expect(await outcome(Object.assign(new Error('deadlock'), { code: '40P01' }), 'b')).toBe(
      'pending',
    );
    expect(await outcome(new TenantTxAbortedError('connection closed'), 'c')).toBe('pending');
    expect(await outcome(Object.assign(new Error('unique'), { code: '23505' }), 'd')).toBe(
      'failed',
    );
    expect(await outcome(new Error('a bug'), 'e')).toBe('failed');
    await expectUnchanged(bench, before);
  });
});

describe('the permission at execution of a tool with no target', () => {
  const untargeted: Tool = {
    ...(TOOLS.find((tool) => tool.name === 'task.create') as WriteTool),
    name: 'note.add',
    input: z.strictObject({}),
    prepare: () => Promise.resolve({ targets: [], versions: [], preview: [] }),
    execute: () => Promise.resolve({ done: true }),
  };

  it.each([
    ['nobody', 'executed'],
    ['specialist', 'failed'],
    ['manager', 'failed'],
  ])('when %s lost it after the approval: %s', async (who, status) => {
    const options = { user: 'acme_demo/specialist', tools: [untargeted] } as const;
    const executor = await bench.executor({ ...options, hooks: crashAt('internal:beforeCommit') });
    const id = await propose(executor, 'note.add', {});
    await expect(approve(executor, id, await ctx())).rejects.toThrow('crash');
    if (who !== 'nobody') {
      // The specialist asked for it, the manager approved it.
      await bench.inTenant('acme_demo', (tx) =>
        tablesOf(tx)
          .updateTable('poc.role_assignment')
          .set({ role_id: acme('role/assistant') })
          .where('membership_id', '=', member(who))
          .execute(),
      );
    }
    const [recovered] = await (await bench.executor(options)).recoverPending('run-1');
    expect(recovered?.result.status).toBe(status);
  });
});

describe('a proposal that cannot be recovered', () => {
  const broken = (name: string): Tool => ({
    ...(TOOLS.find((tool) => tool.name === name) as WriteTool),
    prepare: () => Promise.reject(new Error('relation hidden_detail is gone')),
  });

  it.each<[name: string, crash: string, args: () => object]>([
    ['task.assign', 'internal:beforeCommit', () => assigned('t01', 'specialist2')],
    [
      'reminder.send',
      'external:beforeIntent',
      () => ({ documentRequestId: acme('documentRequest/1'), text: 'x' }),
    ],
    [
      'reminder.send',
      'external:intentStored',
      () => ({ documentRequestId: acme('documentRequest/1'), text: 'x' }),
    ],
  ])('says why in the record alone: %s after %s', async (name, crash, args) => {
    const executor = await bench.executor({ hooks: crashAt(crash) });
    const id = await propose(executor, name, args());
    await expect(approve(executor, id, await ctx())).rejects.toThrow('crash');
    // Past the lease of a stored intent.
    bench.advance(60_000);
    const restarted = await bench.executor({ tools: [broken(name)] });
    const recovered = await restarted.recoverPending('run-1');
    expect(JSON.stringify([recovered, bench.events])).not.toContain('hidden_detail');
    const details = (await steps(bench))
      .filter((step) => step.kind === 'recovery')
      .map((step) => step.detail ?? '');
    expect(details.join()).toContain('hidden_detail');
  });
});
