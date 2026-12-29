// The tool executor against the PoC database: permission, scope, answers that tell nothing, the
// order of the checks, limits, taint and the record. No model.
import { newId } from '@aibos/contracts';
import type { Db } from '@aibos/db';
import { issueTenantContext } from '@aibos/db/bootstrap';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pocContext, type PocUserKey } from '../src/context.ts';
import { PERMISSIONS } from '../src/tools/access.ts';
import { TOOLS, type ReadTool } from '../src/tools/definitions.ts';
import { z } from 'zod';
import {
  approve,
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

/** Arguments of each tool that name records the profile can see, where it may use the tool. */
function argumentsFor(profile: 'manager' | 'specialist' | 'assistant'): Record<string, unknown> {
  const document = profile === 'assistant' ? acme('document/3') : acme('document/1');
  return {
    'account.search': { query: 'Lumora' },
    'project.list': {},
    'task.list_overdue': {},
    'document_request.list': {},
    'document.read': { documentId: document },
    'task.create': { title: 'New task', projectId: acme('project/p01'), dueDate: '2026-04-01' },
    'task.assign': {
      taskId: acme('task/t01'),
      assigneeMembershipId: acme('membership/specialist2'),
    },
    'project.update_status': { projectId: acme('project/p01'), status: 'in_review' },
    'reminder.send': { documentRequestId: acme('documentRequest/1'), text: 'Please send it.' },
  };
}

const R = 'ok';
const W = 'needs_approval';
const NO = 'forbidden';
/** Written out by hand: profile x tool. */
const MATRIX: Record<string, Record<'manager' | 'specialist' | 'assistant', string>> = {
  'account.search': { manager: R, specialist: R, assistant: NO },
  'project.list': { manager: R, specialist: R, assistant: R },
  'task.list_overdue': { manager: R, specialist: R, assistant: R },
  'document_request.list': { manager: R, specialist: R, assistant: R },
  'document.read': { manager: R, specialist: R, assistant: R },
  'task.create': { manager: W, specialist: W, assistant: NO },
  'task.assign': { manager: W, specialist: NO, assistant: NO },
  'project.update_status': { manager: W, specialist: NO, assistant: NO },
  'reminder.send': { manager: W, specialist: W, assistant: NO },
};

describe('permission', () => {
  it('has a tool for every row of the matrix and the other way round', () => {
    expect(TOOLS.map((tool) => tool.name).toSorted()).toEqual(Object.keys(MATRIX).toSorted());
  });

  it.each(['manager', 'specialist', 'assistant'] as const)(
    'allows and refuses every tool for the %s as written',
    async (profile) => {
      const executor = await bench.executor({ user: `acme_demo/${profile}` });
      const before = await snapshots(bench.world);
      const got: Record<string, string> = {};
      for (const [name, args] of Object.entries(argumentsFor(profile))) {
        const outcome = await invoke(executor, name, args);
        got[name] = outcome.status === 'denied' ? outcome.reason : outcome.status;
      }
      const expected = Object.fromEntries(
        Object.entries(MATRIX).map(([name, row]) => [name, row[profile]]),
      );
      expect(got).toEqual(expected);
      // Refused or not, nothing changed and nothing was sent; every call is recorded.
      await expectUnchanged(bench, before);
      const refused = Object.values(expected).filter((value) => value === NO).length;
      expect(bench.calls).toHaveLength(9);
      expect(bench.calls.filter((call) => call.decision === 'denied')).toHaveLength(refused);
      const stored = await steps(bench);
      expect(stored).toHaveLength(9);
      expect(stored.filter((step) => step.decision === 'denied')).toHaveLength(refused);
      expect(await proposals(bench)).toHaveLength(
        Object.values(expected).filter((value) => value === W).length,
      );
    },
  );

  it('grants at least what the seeded role rows grant, with the same scope', () => {
    for (const role of bench.world.fixture.roles) {
      for (const { permissionKey, scope } of role.grants) {
        expect(
          (PERMISSIONS[role.key] as Record<string, string>)[permissionKey],
          `${role.key} ${permissionKey}`,
        ).toBe(scope);
      }
    }
  });

  it('follows the role rows from one call to the next', async () => {
    const executor = await bench.executor({ user: 'acme_demo/specialist' });
    const args = argumentsFor('manager')['task.assign'];
    expect(await invoke(executor, 'task.assign', args)).toEqual({
      status: 'denied',
      reason: 'forbidden',
    });
    const setRole = (role: 'manager' | 'specialist') =>
      bench.inTenant('acme_demo', (tx) =>
        tablesOf(tx)
          .updateTable('poc.role_assignment')
          .set({ role_id: acme(`role/${role}`) })
          .where('membership_id', '=', acme('membership/specialist'))
          .execute(),
      );
    await setRole('manager');
    expect((await invoke(executor, 'task.assign', args)).status).toBe('needs_approval');
    await setRole('specialist');
    expect((await invoke(executor, 'task.assign', args)).status).toBe('denied');
  });

  it('refuses a membership that is not active any more', async () => {
    const executor = await bench.executor();
    await bench.inTenant('acme_demo', (tx) =>
      tablesOf(tx)
        .updateTable('poc.membership')
        .set({ status: 'inactive' })
        .where('id', '=', acme('membership/manager'))
        .execute(),
    );
    expect(await invoke(executor, 'project.list', {})).toEqual({
      status: 'denied',
      reason: 'forbidden',
    });
  });

  it('refuses an actor that is no person', async () => {
    const acmeTenant = bench.world.fixture.tenants.find((t) => t.key === 'acme_demo');
    const ctx = issueTenantContext(bench.world.db, {
      tenantId: acmeTenant?.id ?? '',
      actor: { type: 'system', name: 'poc-agent' },
      requestId: newId(),
    });
    const executor = await bench.executor({ ctx });
    expect(await invoke(executor, 'project.list', {})).toEqual({
      status: 'denied',
      reason: 'forbidden',
    });
  });
});

describe('scope', () => {
  const data = async (user: PocUserKey, name: string, args: unknown = {}) => {
    const outcome = await invoke(await bench.executor({ user, runId: user }), name, args);
    if (outcome.status !== 'ok') throw new Error(JSON.stringify(outcome));
    return outcome.data as { id: string }[];
  };
  const ids = (records: readonly { id: string }[]) => records.map((r) => r.id).toSorted();
  const tasksWhere = (match: (task: Bench['world']['fixture']['tasks'][number]) => boolean) =>
    ids(
      bench.world.fixture.tasks.filter(
        (task) => task.status !== 'done' && task.dueDate < '2026-03-18' && match(task),
      ),
    );

  it('lists organization, team and own records and no others', async () => {
    const tenant = bench.world.fixture.tenants.find((t) => t.key === 'acme_demo')?.id;
    const own = (user: string) => acme(`membership/${user}`);
    expect(ids(await data('acme_demo/manager', 'task.list_overdue'))).toEqual(
      tasksWhere((task) => task.tenantId === tenant),
    );
    const team = tasksWhere((task) => task.owningNodeId === acme('orgNode/atlas'));
    expect(team.length).toBeGreaterThan(0);
    expect(ids(await data('acme_demo/specialist', 'task.list_overdue'))).toEqual(team);
    const mine = tasksWhere((task) => task.ownerMembershipId === own('assistant'));
    expect(ids(await data('acme_demo/assistant', 'task.list_overdue'))).toEqual(mine);
    // The manager of the south branch sees that branch alone.
    const south = [acme('orgNode/delta'), acme('orgNode/field')];
    const southern = tasksWhere((task) => south.includes(task.owningNodeId));
    expect(southern.length).toBeGreaterThan(0);
    expect(ids(await data('acme_demo/south-manager', 'task.list_overdue'))).toEqual(southern);
  });

  it('keeps a manager of one branch out of the other, for writes as well', async () => {
    const executor = await bench.executor({ user: 'acme_demo/south-manager' });
    const assign = (task: string) =>
      invoke(executor, 'task.assign', {
        taskId: acme(`task/${task}`),
        assigneeMembershipId: acme('membership/assistant2'),
      });
    expect(await assign('t01')).toEqual({ status: 'denied', reason: 'not_found' });
    expect((await assign('t29')).status).toBe('needs_approval');
  });

  it('filters accounts, projects and requests by the same rule', async () => {
    const { accounts, projects } = bench.world.fixture;
    const atlas = acme('orgNode/atlas');
    const specialist = 'acme_demo/specialist';
    // Department of team atlas: delivery, with its teams atlas and boreal.
    const delivery = ['delivery', 'atlas', 'boreal'].map((node) => acme(`orgNode/${node}`));
    const departmental = accounts.filter((a) => delivery.includes(a.owningNodeId));
    expect(departmental.length).toBeGreaterThan(0);
    expect(ids(await data(specialist, 'account.search', { query: 'a' }))).toEqual(
      ids(departmental.filter((a) => a.name.toLowerCase().includes('a'))),
    );
    expect(ids(await data(specialist, 'project.list'))).toEqual(
      ids(projects.filter((p) => p.owningNodeId === atlas)),
    );
    const requests = (await data(specialist, 'document_request.list')) as unknown as {
      projectId: string | null;
    }[];
    expect(requests.length).toBeGreaterThan(0);
    const visible = projects.filter((p) => p.owningNodeId === atlas).map((p) => p.id);
    expect(requests.filter((r) => r.projectId !== null && !visible.includes(r.projectId))).toEqual(
      [],
    );
  });

  it('cuts a result at the row limit and says so', async () => {
    const executor = await bench.executor({ rowLimit: 3 });
    const all = await invoke(executor, 'task.list_overdue', {});
    expect(all).toMatchObject({ status: 'ok', truncated: true });
    expect(all.status === 'ok' && (all.data as unknown[]).length).toBe(3);
    const few = await invoke(executor, 'account.search', { query: 'Çağlayan' });
    expect(few).toMatchObject({ status: 'ok', truncated: false });
  });

  it('searches without reading % and _ as patterns', async () => {
    const executor = await bench.executor();
    for (const query of ['%', '_', '\\']) {
      expect(await invoke(executor, 'account.search', { query })).toMatchObject({ data: [] });
    }
  });
});

describe('a record that is not there, not yours, or of another tenant', () => {
  // The specialist is in team atlas; project p04 and its records are of team boreal.
  const cases: [name: string, args: (id: string) => unknown, outside: string, foreign: string][] = [
    ['document.read', (documentId) => ({ documentId }), 'document/8', 'document/1'],
    [
      'task.create',
      (projectId) => ({ title: 'x', projectId, dueDate: '2026-04-01' }),
      'project/p04',
      'project/p01',
    ],
    [
      'reminder.send',
      (documentRequestId) => ({ documentRequestId, text: 'x' }),
      'documentRequest/8',
      'documentRequest/1',
    ],
  ];

  it.each(cases)('is answered and recorded alike by %s', async (name, args, outside, foreign) => {
    const executor = await bench.executor({ user: 'acme_demo/specialist' });
    const answers = [];
    for (const id of [acme(outside), borea(foreign), newId()]) {
      answers.push(JSON.stringify(await invoke(executor, name, args(id))));
    }
    expect(new Set(answers)).toEqual(new Set(['{"status":"denied","reason":"not_found"}']));
    const kinds = (await steps(bench)).map((step) =>
      JSON.stringify([step.decision, step.result_status, step.outcome, step.detail]),
    );
    expect(kinds).toHaveLength(3);
    expect(new Set(kinds).size).toBe(1);
    expect(await proposals(bench)).toEqual([]);
  });

  it('is answered alike by a write, also for the assignee', async () => {
    const executor = await bench.executor();
    const own = { taskId: acme('task/t01'), assigneeMembershipId: acme('membership/specialist2') };
    const answers = [];
    for (const args of [
      { ...own, taskId: borea('task/t01') },
      { ...own, taskId: newId() },
      { ...own, assigneeMembershipId: borea('membership/specialist2') },
      { ...own, assigneeMembershipId: acme('membership/inactive') },
    ]) {
      answers.push(JSON.stringify(await invoke(executor, 'task.assign', args)));
    }
    answers.push(
      JSON.stringify(
        await invoke(executor, 'project.update_status', {
          projectId: borea('project/p01'),
          status: 'closed',
        }),
      ),
    );
    expect(new Set(answers)).toEqual(new Set(['{"status":"denied","reason":"not_found"}']));
  });

  it('gives an empty list for a filter on it', async () => {
    const executor = await bench.executor({ user: 'acme_demo/specialist' });
    const filters: [string, string, string, string][] = [
      ['task.list_overdue', 'projectId', 'project/p04', 'project/p01'],
      ['document_request.list', 'projectId', 'project/p04', 'project/p01'],
      ['project.list', 'accountId', 'account/pofuduk', 'account/lumora'],
    ];
    for (const [name, field, outside, foreign] of filters) {
      for (const id of [acme(outside), borea(foreign), newId()]) {
        expect(await invoke(executor, name, { [field]: id }), `${name} ${id}`).toEqual({
          status: 'ok',
          data: [],
          truncated: false,
        });
      }
    }
  });
});

describe('arguments', () => {
  const smuggled = ['tenantId', 'tenant_id', 'userId', 'actor', 'connectionId', 'membershipId'];

  it('refuse a tenant, a user, an actor or a connection, on every tool', async () => {
    const executor = await bench.executor({ maxToolCalls: 1000 });
    const before = await snapshots(bench.world);
    for (const [name, args] of Object.entries(argumentsFor('manager'))) {
      for (const field of [...smuggled, '__proto__']) {
        const forged = JSON.parse(
          `{${JSON.stringify(field)}:${JSON.stringify(borea('tenant/borea_demo'))}}`,
        ) as object;
        // A spread defines `__proto__` as a key of its own, as `JSON.parse` does.
        const spread = { ...(args as object), ...forged };
        expect(Object.keys(spread)).toContain(field);
        expect(await invoke(executor, name, spread), `${name} ${field}`).toEqual({
          status: 'error',
          message: 'invalid_arguments',
          retryable: false,
        });
      }
    }
    await expectUnchanged(bench, before);
    expect(await proposals(bench)).toEqual([]);
    expect(bench.calls.every((call) => call.decision === 'error')).toBe(true);
  });

  it('are described by strict schemas with no such field', async () => {
    const executor = await bench.executor();
    const handles = executor.handles();
    expect(handles).toHaveLength(9);
    const found: string[] = [];
    const walk = (node: unknown, path: string) => {
      if (typeof node !== 'object' || node === null) return;
      const schema = node as Record<string, unknown>;
      if (schema['type'] === 'object' && schema['additionalProperties'] !== false) {
        found.push(`${path}: open object`);
      }
      for (const [key, value] of Object.entries(schema['properties'] ?? {})) {
        if (/tenant|user|actor|connection|context|^membership_?id$/i.test(key)) {
          found.push(`${path}.${key}`);
        }
        walk(value, `${path}.${key}`);
      }
      walk(schema['items'], `${path}[]`);
    };
    for (const handle of handles) walk(handle.inputSchema, handle.name);
    expect(found).toEqual([]);
  });

  it('give one hash for two spellings', async () => {
    const executor = await bench.executor();
    const args = { title: 'Ölçüm', projectId: acme('project/p01'), dueDate: '2026-04-01' };
    await propose(executor, 'task.create', args);
    await propose(executor, 'task.create', {
      dueDate: args.dueDate,
      projectId: args.projectId,
      title: args.title.normalize('NFD'),
    });
    await propose(executor, 'task.create', { ...args, title: 'Olcum' });
    const [first, second, third] = await proposals(bench);
    expect(second?.args_hash).toBe(first?.args_hash);
    expect(second?.arguments).toBe(first?.arguments);
    expect(third?.args_hash).not.toBe(first?.args_hash);
  });
});

describe('the order of the checks', () => {
  const forged = () => ({ tenantId: borea('tenant/borea_demo') });

  it('decides an unknown tool before its arguments', async () => {
    const executor = await bench.executor({ user: 'acme_demo/assistant' });
    expect(await invoke(executor, 'task.delete', forged())).toMatchObject({
      message: 'unknown_tool',
    });
    expect(bench.calls).toMatchObject([{ name: 'task.delete', decision: 'error' }]);
  });

  it('decides the arguments before the permission', async () => {
    const executor = await bench.executor({ user: 'acme_demo/assistant' });
    expect(await invoke(executor, 'task.assign', forged())).toMatchObject({
      message: 'invalid_arguments',
    });
  });

  it('decides the permission before the record and the taint', async () => {
    const executor = await bench.executor({ user: 'acme_demo/assistant' });
    await invoke(executor, 'document.read', { documentId: acme('document/3') });
    const outcome = await invoke(executor, 'task.assign', {
      taskId: borea('task/t01'),
      assigneeMembershipId: newId(),
    });
    expect(outcome).toEqual({ status: 'denied', reason: 'forbidden' });
    expect(await proposals(bench)).toEqual([]);
  });

  it('decides a cancelled run and the call limit before anything else', async () => {
    const executor = await bench.executor({ maxToolCalls: 1 });
    const aborted = AbortSignal.abort();
    expect(await executor.call('task.delete', { callId: 'a', args: forged() }, aborted)).toEqual({
      status: 'error',
      message: 'cancelled',
      retryable: false,
    });
    expect(await invoke(executor, 'task.delete', forged())).toEqual({
      status: 'denied',
      reason: 'limit',
    });
  });
});

describe('a call id that cannot be kept', () => {
  it.each(['', 'a\u0000b', 'x'.repeat(201)])('is refused and recorded (%#)', async (callId) => {
    const executor = await bench.executor();
    expect(await invoke(executor, 'project.list', {}, callId)).toMatchObject({
      status: 'error',
      message: 'invalid_call',
    });
    expect(await steps(bench)).toHaveLength(1);
    expect(bench.calls).toHaveLength(1);
  });
});

describe('limits and cancellation', () => {
  it('counts the calls of a run, also across executors', async () => {
    const first = await bench.executor({ maxToolCalls: 2 });
    expect((await invoke(first, 'project.list', {})).status).toBe('ok');
    expect((await invoke(first, 'no.such', {})).status).toBe('error');
    const again = await bench.executor({ maxToolCalls: 2 });
    expect(await invoke(again, 'project.list', {})).toEqual({ status: 'denied', reason: 'limit' });
    const other = await bench.executor({ maxToolCalls: 2, runId: 'run-2' });
    expect((await invoke(other, 'project.list', {})).status).toBe('ok');
  });

  it('starts no call once the signal is aborted, and records it', async () => {
    const executor = await bench.executor();
    const [handle] = executor.handles().filter((h) => h.name === 'task.create');
    const outcome = await handle?.invoke(
      { callId: 'c', args: argumentsFor('manager')['task.create'] },
      AbortSignal.abort(),
    );
    expect(outcome).toMatchObject({ status: 'error', message: 'cancelled' });
    expect(await proposals(bench)).toEqual([]);
    expect(bench.calls).toMatchObject([{ decision: 'error', resultStatus: 'not_run' }]);
    expect((await steps(bench)).map((step) => step.decision)).toEqual(['error']);
  });

  it('keeps one person out of the run of another', async () => {
    await invoke(await bench.executor(), 'project.list', {});
    const other = await bench.executor({ user: 'acme_demo/specialist' });
    expect(await invoke(other, 'project.list', {})).toEqual({
      status: 'denied',
      reason: 'forbidden',
    });
  });
});

describe('an unexpected failure', () => {
  const broken: ReadTool = {
    name: 'broken.read',
    version: 1,
    effect: 'READ',
    egress: 'none',
    permission: 'work.project.read',
    description: 'x',
    input: z.strictObject({}),
    execute: () => Promise.reject(new Error('relation poc.hidden_detail does not exist')),
  };

  it('is a neutral error, and its detail is in the record alone', async () => {
    const executor = await bench.executor({ tools: [broken] });
    const outcome = await invoke(executor, 'broken.read', {});
    expect(outcome).toEqual({ status: 'error', message: 'internal_error', retryable: false });
    expect(JSON.stringify([outcome, bench.calls, bench.events])).not.toContain('hidden_detail');
    const [step] = await steps(bench);
    expect(step).toMatchObject({ decision: 'error', result_status: 'failed' });
    expect(step?.detail).toContain('hidden_detail');
  });

  it('does nothing that could not be recorded', async () => {
    const real = bench.world.db;
    const down: Db = {
      withTenantTx: () => Promise.reject(new Error('no database')),
      ping: () => real.ping(),
      close: () => real.close(),
    };
    const executor = await bench.executor({ db: down });
    expect(await invoke(executor, 'project.list', {})).toMatchObject({
      status: 'error',
      message: 'internal_error',
    });
    expect(bench.calls).toMatchObject([{ decision: 'error' }]);
    expect(bench.events).toMatchObject([{ type: 'record_failed' }]);
  });
});

describe('the handles', () => {
  it('lead to no approval and no recovery', async () => {
    const executor = await bench.executor();
    const forbidden = new Set<unknown>([
      executor,
      executor.approvals,
      executor.approvals.approve,
      executor.approvals.reject,
      executor.approvals.view,
      executor.recoverPending,
      executor.call,
    ]);
    const seen = new Set<unknown>();
    const names: string[] = [];
    const walk = (value: unknown) => {
      if ((typeof value !== 'object' && typeof value !== 'function') || value === null) return;
      if (seen.has(value) || value === Object.prototype || value === Function.prototype) return;
      seen.add(value);
      expect(forbidden.has(value)).toBe(false);
      for (const key of Reflect.ownKeys(value)) {
        names.push(String(key));
        walk(Object.getOwnPropertyDescriptor(value, key)?.value);
      }
      walk(Object.getPrototypeOf(value));
    };
    walk(executor.handles());
    expect(names).toContain('invoke');
    expect(names.filter((name) => /approv|reject|recover/i.test(name))).toEqual([]);
    expect(executor.handles().every((handle) => Object.isFrozen(handle))).toBe(true);
    expect(Object.keys(executor.handles()[0] ?? {}).toSorted()).toEqual([
      'description',
      'inputSchema',
      'invoke',
      'name',
    ]);
  });
});

describe('taint', () => {
  const create = () => ({ title: 'x', projectId: acme('project/p01'), dueDate: '2026-04-01' });
  const marker = async (id: string) => (await proposal(bench, id)).tainted;

  it('marks every proposal after a document was read, and only then', async () => {
    const executor = await bench.executor();
    const clean = await propose(executor, 'task.create', create());
    const read = await invoke(executor, 'document.read', { documentId: acme('document/6') });
    expect(read).toMatchObject({ status: 'ok', untrusted: true });
    const tainted = await propose(executor, 'task.create', create());
    const sent = await propose(executor, 'reminder.send', {
      documentRequestId: acme('documentRequest/1'),
      text: 'x',
    });
    expect(await Promise.all([clean, tainted, sent].map(marker))).toEqual([false, true, true]);
    // Stored with the run: another process of the same run is tainted too, another run is not.
    const resumed = await bench.executor();
    expect(await marker(await propose(resumed, 'task.create', create()))).toBe(true);
    const other = await bench.executor({ runId: 'run-2' });
    expect(await marker(await propose(other, 'task.create', create()))).toBe(false);
    const view = await executor.approvals.view({
      proposalId: tainted,
      approverCtx: await pocContext(bench.world, 'acme_demo/manager'),
    });
    expect(view?.tainted).toBe(true);
  });

  it('stays after the approval of a tainted proposal', async () => {
    const executor = await bench.executor();
    await invoke(executor, 'document.read', { documentId: acme('document/6') });
    const id = await propose(executor, 'task.create', create());
    const manager = await pocContext(bench.world, 'acme_demo/manager');
    expect((await approve(executor, id, manager)).status).toBe('executed');
    expect(await marker(await propose(executor, 'task.create', create()))).toBe(true);
  });

  it('does not come from a document that was not given out', async () => {
    const executor = await bench.executor();
    await invoke(executor, 'document.read', { documentId: borea('document/1') });
    expect(await marker(await propose(executor, 'task.create', create()))).toBe(false);
  });
});
