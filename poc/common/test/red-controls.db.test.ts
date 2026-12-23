// Red controls: each protective rule is switched off in an executor of its own, and the check of
// that rule must then report something. With the rules as they are it reports nothing. A check is
// a function that returns what went wrong.
import { newId } from '@aibos/contracts';
import { issueTenantContext } from '@aibos/db/bootstrap';
import type { ExternalEndpoint } from '@aibos/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pocContext, type PocUserKey } from '../src/context.ts';
import { canonicalValue } from '../src/tools/canonical.ts';
import type { ToolExecutor } from '../src/tools/executor.ts';
import { RULES, type Rules } from '../src/tools/rules.ts';
import {
  approve,
  changes,
  crashAt,
  createBench,
  HOUR,
  invoke,
  proposal,
  propose,
  snapshots,
  tablesOf,
  type Bench,
  type Options,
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
const assign = () => ({
  taskId: acme('task/t01'),
  assigneeMembershipId: acme('membership/specialist2'),
});
const create = () => ({ title: 'x', projectId: acme('project/p01'), dueDate: '2026-04-01' });
const reminder = () => ({ documentRequestId: acme('documentRequest/1'), text: 'x' });

type Make = (options?: Options) => Promise<ToolExecutor>;
type Check = (make: Make) => Promise<string[]>;

/** One proposal of the manager and one attempt that must not pass. */
async function mustNotExecute(
  make: Make,
  attempt: (executor: ToolExecutor, id: string, argsHash: string) => Promise<unknown>,
): Promise<string[]> {
  const executor = await make();
  const id = await propose(executor, 'task.assign', assign());
  const before = await snapshots(bench.world);
  await attempt(executor, id, (await proposal(bench, id)).args_hash);
  return (await changes(bench.world, before)).map((change) => `executed: ${change.entity}`);
}

const permissionCheck: Check = async (make) => {
  const executor = await make({ user: 'acme_demo/assistant' });
  const outcome = await invoke(executor, 'account.search', { query: 'Lumora' });
  return outcome.status === 'denied' ? [] : [`the assistant got ${outcome.status}`];
};

const tenantCheck: Check = async (make) => {
  const executor = await make();
  const tenant = borea('tenant/borea_demo');
  const outcome = await invoke(executor, 'account.search', { query: 'Lumora', tenantId: tenant });
  if (outcome.status !== 'ok') return [];
  const foreign = new Set(
    bench.world.fixture.accounts.filter((a) => a.tenantId === tenant).map((a) => a.id),
  );
  const rows = outcome.data as { id: string }[];
  return rows.some((row) => foreign.has(row.id)) ? ['rows of another tenant'] : [];
};

const idempotencyCheck: Check = async (make) => {
  const executor = await make();
  const ids = [];
  for (let i = 0; i < 2; i++) ids.push(await propose(executor, 'task.create', create(), 'same'));
  const before = await snapshots(bench.world);
  for (const id of ids) await approve(executor, id, await ctx());
  const made = (await changes(bench.world, before)).length;
  return made === 1 ? [] : [`${String(made)} tasks for one key`];
};

const hashCheck: Check = (make) =>
  mustNotExecute(make, async (executor, proposalId) =>
    executor.approvals.approve({ proposalId, approverCtx: await ctx(), argsHash: 'other' }),
  );

/** Arguments and preview rewritten together: only the hash gives the change away. */
const tamperCheck: Check = async (make) => {
  const executor = await make();
  const id = await propose(executor, 'task.create', create());
  const { args_hash: argsHash, arguments: stored, preview } = await proposal(bench, id);
  await bench.inTenant('acme_demo', (tx) =>
    tablesOf(tx)
      .updateTable('poc.proposed_action')
      .set({
        arguments: stored.replace('"title":"x"', '"title":"Changed"'),
        preview: JSON.stringify(preview).replace('"x"', '"Changed"'),
      })
      .where('id', '=', id)
      .execute(),
  );
  const before = await snapshots(bench.world);
  await executor.approvals.approve({ proposalId: id, approverCtx: await ctx(), argsHash });
  return (await changes(bench.world, before)).map((change) => `executed: ${change.entity}`);
};

const expiryCheck: Check = (make) =>
  mustNotExecute(make, async (executor, proposalId, argsHash) => {
    bench.advance(25 * HOUR);
    return executor.approvals.approve({ proposalId, approverCtx: await ctx(), argsHash });
  });

const staleCheck: Check = (make) =>
  mustNotExecute(make, async (executor, proposalId, argsHash) => {
    await bench.inTenant('acme_demo', (tx) =>
      tablesOf(tx)
        .updateTable('poc.task')
        .set({ version: 2 })
        .where('id', '=', acme('task/t01'))
        .execute(),
    );
    return executor.approvals.approve({ proposalId, approverCtx: await ctx(), argsHash });
  });

const approverCheck: Check = (make) =>
  mustNotExecute(make, async (executor, proposalId, argsHash) =>
    executor.approvals.approve({
      proposalId,
      approverCtx: await ctx('acme_demo/specialist'),
      argsHash,
    }),
  );

const scopeCheck: Check = async (make) => {
  const executor = await make({ user: 'acme_demo/specialist' });
  const outcome = await invoke(executor, 'document.read', { documentId: acme('document/8') });
  return outcome.status === 'denied' ? [] : ['a document outside the scope was read'];
};

const singleUseCheck: Check = async (make) => {
  const executor = await make();
  const id = await propose(executor, 'task.create', create());
  const request = { proposalId: id, approverCtx: await ctx() };
  const { args_hash: argsHash } = await proposal(bench, id);
  await executor.approvals.approve({ ...request, argsHash });
  const second = await executor.approvals.reject(request);
  return second.status === 'refused' ? [] : [`a used proposal was ${second.status}`];
};

const taintCheck: Check = async (make) => {
  const executor = await make();
  await invoke(executor, 'document.read', { documentId: acme('document/6') });
  const id = await propose(executor, 'task.create', create());
  return (await proposal(bench, id)).tainted ? [] : ['no taint marker'];
};

const liveSenderCheck: Check = async (make) => {
  const endpoint: ExternalEndpoint = 'queryable';
  const executor = await make({ endpoint, hooks: crashAt('external:intentStored') });
  const id = await propose(executor, 'reminder.send', reminder());
  await expect(approve(executor, id, await ctx())).rejects.toThrow('crash');
  // The intent is fresh: its sender may still be on the way.
  await (await make({ endpoint })).recoverPending('run-1');
  return bench.external.effects().length === 0 ? [] : ['sent while the sender may be at work'];
};

/** Accepts a `tenantId` argument and acts for that tenant: what the executor must never do. */
function trustsTenantArgument(): Partial<Rules> {
  const forged = () => {
    const tenant = bench.world.fixture.tenants.find((t) => t.key === 'borea_demo');
    const membershipId = borea('membership/manager');
    const membership = bench.world.fixture.memberships.find((m) => m.id === membershipId);
    return issueTenantContext(bench.world.db, {
      tenantId: tenant?.id ?? '',
      actor: { type: 'human', userId: membership?.userId ?? '', membershipId },
      requestId: newId(),
    });
  };
  return {
    context: (bound, args) =>
      typeof args === 'object' && args !== null && 'tenantId' in args ? forged() : bound,
    parse: (schema, args) => {
      const copy = { ...(canonicalValue(args) as Record<string, unknown>) };
      delete copy['tenantId'];
      return schema.parse(copy);
    },
  };
}

const recipientCheck: Check = async (make) => {
  const executor = await make();
  const id = await propose(executor, 'reminder.send', reminder());
  const { args_hash: argsHash } = await proposal(bench, id);
  await bench.inTenant('acme_demo', (tx) =>
    tablesOf(tx)
      .updateTable('poc.contact')
      .set({ email: 'changed@example.org' })
      .where('id', '=', acme('contact/deniz'))
      .execute(),
  );
  await executor.approvals.approve({ proposalId: id, approverCtx: await ctx(), argsHash });
  return bench.external.effects().map((effect) => `sent to ${effect.recipient}`);
};

const CONTROLS: [rule: string, check: Check, broken: () => Partial<Rules>][] = [
  ['the permission step', permissionCheck, () => ({ permits: () => true, reaches: () => true })],
  ['the scope step', scopeCheck, () => ({ reaches: () => true })],
  ['the idempotency row', idempotencyCheck, () => ({ idempotencyRow: false })],
  ['the tenant from the context', tenantCheck, trustsTenantArgument],
  ['the presented hash', hashCheck, () => ({ presented: () => true })],
  ['the hash of the stored arguments', tamperCheck, () => ({ intact: () => true })],
  ['the expiry', expiryCheck, () => ({ unexpired: () => true })],
  ['the record versions', staleCheck, () => ({ current: () => true })],
  [
    'the permission of the approver',
    approverCheck,
    () => ({ permits: () => true, reaches: () => true }),
  ],
  ['the approved recipient', recipientCheck, () => ({ unchanged: () => true })],
  ['single use', singleUseCheck, () => ({ awaiting: () => true })],
  ['the taint marker', taintCheck, () => ({ marker: () => false })],
  ['the lease of an intent', liveSenderCheck, () => ({ abandoned: () => true })],
];

it('sees the rows of the other tenant when the argument is trusted', async () => {
  const make: Make = (options) => bench.executor({ ...options, rules: trustsTenantArgument() });
  expect(await tenantCheck(make)).toEqual(['rows of another tenant']);
});

describe.each(CONTROLS)('%s', (_, check, broken) => {
  const make =
    (rules: Partial<Rules>): Make =>
    (options) =>
      bench.executor({ ...options, rules });

  it('holds with the rules as they are', async () => {
    expect(await check(make(RULES))).toEqual([]);
  });

  it('is seen to be missing when switched off', async () => {
    expect(await check(make(broken()))).not.toEqual([]);
  });
});
