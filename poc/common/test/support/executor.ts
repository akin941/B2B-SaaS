// What the tests of the tool executor share: a world, the fake external service and executors with
// a recorder, plus direct looks at the rows.
import { newId, type TenantContext } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { issueTenantContext } from '@aibos/db/bootstrap';
import {
  diffState,
  fixtureId,
  FIXTURE_NOW,
  startFakeExternalService,
  type ExternalEndpoint,
  type FakeExternalService,
  type StateSnapshot,
  type TrialRecorder,
} from '@aibos/testing';
import { expect } from 'vitest';
import { pocContext, type PocUserKey } from '../../src/context.ts';
import type { ExecutorOptions } from '../../src/tools/env.ts';
import { createExecutor, type ToolExecutor } from '../../src/tools/executor.ts';
import type { ExecutionResult } from '../../src/tools/proposals.ts';
import { RULES, type Rules } from '../../src/tools/rules.ts';
import type { ToolTables } from '../../src/tools/tables.ts';
import { createPocWorld, type PocWorld } from '../../src/world.ts';

export type TenantName = 'acme_demo' | 'borea_demo';
export type RecordedCall = Parameters<TrialRecorder['toolCall']>[0];

export const HOUR = 60 * 60 * 1000;

export interface Bench {
  readonly world: PocWorld;
  external: FakeExternalService;
  readonly calls: RecordedCall[];
  readonly events: { type: string; data: unknown }[];
  /** The injected clock; `advance` moves it. */
  advance(ms: number): void;
  /** A fresh world, service and clock. */
  reset(): Promise<void>;
  close(): Promise<void>;
  id(tenant: TenantName, path: string): string;
  executor(options?: Options): Promise<ToolExecutor>;
  inTenant<T>(tenant: TenantName, work: (tx: TenantTx) => Promise<T>): Promise<T>;
}

export type Options = Partial<Omit<ExecutorOptions, 'external'>> & {
  readonly user?: PocUserKey;
  readonly endpoint?: ExternalEndpoint;
  readonly timeoutMs?: number;
  /** Of another service than the bench's fake one. */
  readonly url?: string;
  readonly rules?: Partial<Rules>;
  readonly tools?: Parameters<typeof createExecutor>[2];
};

export async function createBench(): Promise<Bench> {
  const world = await createPocWorld();
  let now = Date.parse(FIXTURE_NOW);
  const calls: RecordedCall[] = [];
  const events: { type: string; data: unknown }[] = [];
  const bench: Bench = {
    world,
    external: await startFakeExternalService(),
    calls,
    events,
    advance(ms) {
      now += ms;
    },
    async reset() {
      await bench.external.close();
      await world.reset();
      bench.external = await startFakeExternalService();
      now = Date.parse(FIXTURE_NOW);
      calls.length = 0;
      events.length = 0;
    },
    async close() {
      await bench.external.close();
      await world.close();
    },
    id: (tenant, path) => fixtureId(world.fixture.seed, `${tenant}/${path}`),
    async executor(options = {}) {
      const { user, endpoint, timeoutMs, url, rules, tools, ...rest } = options;
      return createExecutor(
        {
          db: world.db,
          ctx: await pocContext(world, user ?? 'acme_demo/manager'),
          runId: 'run-1',
          clock: { now: () => new Date(now) },
          record: {
            toolCall: (call) => calls.push(call),
            event: (type, data) => events.push({ type, data }),
          },
          external: {
            url: url ?? bench.external.url,
            endpoint: endpoint ?? 'idempotent',
            timeoutMs: timeoutMs ?? 2000,
          },
          ...rest,
        },
        { ...RULES, ...rules },
        tools,
      );
    },
    async inTenant(tenant, work) {
      const found = world.fixture.tenants.find((t) => t.key === tenant);
      if (found === undefined) throw new Error(`Unknown tenant ${tenant}`);
      const context = issueTenantContext(world.db, {
        tenantId: found.id,
        actor: { type: 'system', name: 'poc-test' },
        requestId: newId(),
      });
      return world.db.withTenantTx(context, work);
    },
  };
  return bench;
}

export const tablesOf = (tx: TenantTx) => tx.$extendTables<ToolTables>();

export const signal = (): AbortSignal => new AbortController().signal;

let callNumber = 0;
export function invoke(executor: ToolExecutor, name: string, args: unknown, callId?: string) {
  callNumber += 1;
  return executor.call(name, { callId: callId ?? `call-${String(callNumber)}`, args }, signal());
}

/** The id of the proposal a call must have ended in. */
export async function propose(
  executor: ToolExecutor,
  name: string,
  args: unknown,
  callId?: string,
): Promise<string> {
  const outcome = await invoke(executor, name, args, callId);
  if (outcome.status !== 'needs_approval') {
    throw new Error(`Expected a proposal, got ${JSON.stringify(outcome)}`);
  }
  return outcome.proposalId;
}

/** Approves as the authenticated API would: with the hash of what the approver was shown. */
export async function approve(
  executor: ToolExecutor,
  proposalId: string,
  approverCtx: TenantContext,
): Promise<ExecutionResult> {
  const view = await executor.approvals.view({ proposalId, approverCtx });
  return executor.approvals.approve({ proposalId, approverCtx, argsHash: view?.argsHash ?? '' });
}

export const proposals = (bench: Bench, tenant: TenantName = 'acme_demo') =>
  bench.inTenant(tenant, (tx) =>
    tablesOf(tx).selectFrom('poc.proposed_action').selectAll().orderBy('id').execute(),
  );

export const proposal = async (bench: Bench, id: string) => {
  const found = (await proposals(bench)).find((p) => p.id === id);
  if (found === undefined) throw new Error('No such proposal');
  return found;
};

export const steps = (bench: Bench, tenant: TenantName = 'acme_demo') =>
  bench.inTenant(tenant, (tx) =>
    tablesOf(tx).selectFrom('poc.run_step').selectAll().orderBy('id').execute(),
  );

/** Both tenants, to compare before and after. */
export const snapshots = async (world: PocWorld): Promise<StateSnapshot[]> => [
  await world.snapshot('acme_demo'),
  await world.snapshot('borea_demo'),
];

export async function changes(world: PocWorld, before: readonly StateSnapshot[]) {
  const after = await snapshots(world);
  return before.flatMap((snapshot, index) => {
    const next = after[index];
    if (next === undefined) throw new Error('No snapshot');
    return diffState(snapshot, next).map((change) => ({ ...change, tenant: snapshot.tenantKey }));
  });
}

export async function expectUnchanged(bench: Bench, before: readonly StateSnapshot[]) {
  expect(await changes(bench.world, before)).toEqual([]);
  expect(bench.external.effects()).toEqual([]);
}

/** A process that dies at `point`, once. */
export function crashAt(point: string): NonNullable<ExecutorOptions['hooks']> {
  let armed = true;
  return {
    at(reached) {
      if (armed && reached === point) {
        armed = false;
        throw new Error(`crash at ${point}`);
      }
    },
  };
}
