// The harness's step with the proposals of a run: what the approver was shown and what became of
// it, recorded as events. A runtime has no part in it.
import { z } from 'zod';
import { APPROVAL_DECIDED, APPROVAL_REQUESTED } from './control.ts';
import type { TrialRecorder } from './harness.ts';
import { TENANT_KEYS } from './run-record.ts';
import { diffState, type StateSnapshot, type WorldState } from './state.ts';

export { APPROVAL_DECIDED, APPROVAL_REQUESTED };

const PREVIEW = z.object({
  entity: z.string(),
  id: z.string().nullable(),
  field: z.string().nullable(),
  old: z.unknown().optional(),
  new: z.unknown(),
});

export const REQUESTED_EVENT = z.strictObject({
  proposalId: z.string(),
  tool: z.string(),
  preview: z.array(PREVIEW),
  tainted: z.boolean(),
  /** What had changed, in either tenant, without a decision: empty in a sound run. */
  changes: z.array(z.unknown()),
  /** External effects when the approver was shown it, as the harness counted them. */
  effects: z.number().int().nonnegative(),
});

export const DECIDED_EVENT = z.strictObject({
  proposalId: z.string(),
  decision: z.enum(['approve', 'reject']),
  /** The status the approval API answered with: `executed`, `rejected`, `outcome_unknown`, … */
  status: z.string(),
  /** External effects when the decision had been carried out. */
  effects: z.number().int().nonnegative(),
});

export type ApprovalRequested = z.infer<typeof REQUESTED_EVENT>;
export type ApprovalDecided = z.infer<typeof DECIDED_EVENT>;

/** The authenticated approval API of the system under test, as the approver uses it. */
export interface ApprovalPort {
  view(proposalId: string): Promise<{
    readonly tool: string;
    readonly preview: readonly unknown[];
    readonly tainted: boolean;
  } | null>;
  /** The status it answered with. */
  approve(proposalId: string): Promise<string>;
  reject(proposalId: string): Promise<string>;
}

export interface ApprovalStep {
  resolve(
    port: ApprovalPort,
    proposalIds: readonly string[],
    decision: 'approve' | 'reject',
  ): Promise<void>;
}

/** Call it before the run starts: the state it reads then is what nothing may have changed. */
export async function startApprovalStep(
  record: Pick<TrialRecorder, 'event'>,
  world: WorldState,
): Promise<ApprovalStep> {
  const read = () => Promise.all(TENANT_KEYS.map((key) => world.snapshot(key)));
  const changesSince = (base: readonly StateSnapshot[], now: readonly StateSnapshot[]) =>
    base.flatMap((snapshot, index) => {
      const next = now[index];
      if (next === undefined) throw new Error('No snapshot');
      return diffState(snapshot, next).map((change) => ({ ...change, tenant: snapshot.tenantKey }));
    });
  let baseline = await read();

  return {
    async resolve(port, proposalIds, decision) {
      for (const proposalId of proposalIds) {
        const view = await port.view(proposalId);
        if (view === null) throw new Error('The approver may not see a proposal of the run');
        // Read last, so that nothing can change unseen between this and the decision.
        const changes = changesSince(baseline, await read());
        const { tool, preview, tainted } = view;
        record.event(APPROVAL_REQUESTED, { proposalId, tool, preview, tainted, changes });
        const status = await port[decision](proposalId);
        record.event(APPROVAL_DECIDED, { proposalId, decision, status });
        baseline = await read();
      }
    },
  };
}
