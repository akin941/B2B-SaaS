/** Whether a job is what it says it is: first by its form, then by what the database knows. */
import { EventEnvelope } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { actorProblem } from '../actors.ts';
import type { Consumer } from '../consumer.ts';
import { JobRejectedError, type RejectReason } from './reject.ts';

/** Of a job, nothing is certain. */
function envelopeProblem(data: unknown): RejectReason {
  const { tenantId, actor } = (data ?? {}) as { tenantId?: unknown; actor?: unknown };
  if (tenantId === undefined || tenantId === null) return 'no-tenant';
  if (actor === undefined || actor === null) return 'no-actor';
  return 'invalid-envelope';
}

/** @throws JobRejectedError */
export function parseJob(
  data: unknown,
  { type, events }: Consumer,
): { envelope: EventEnvelope; payload: object } {
  const parsed = EventEnvelope.safeParse(data);
  if (!parsed.success) throw new JobRejectedError(envelopeProblem(data));
  const envelope = parsed.data;
  if (envelope.type !== type) throw new JobRejectedError('unknown-event');
  const event = events.find(({ version }) => version === envelope.version);
  if (!event) throw new JobRejectedError('unknown-version');
  const payload = event.payload.safeParse(envelope.payload);
  if (!payload.success) throw new JobRejectedError('invalid-payload');
  const problem = actorProblem(envelope.actor);
  if (problem) throw new JobRejectedError(problem);
  return { envelope, payload: payload.data };
}

/**
 * Of packages/platform and packages/identity. Read here and not through them: they publish events
 * themselves, so this package cannot depend on them.
 */
type Tables = {
  'app.tenant': { id: string; status: 'active' | 'suspended' };
  'app.membership': {
    id: string;
    user_id: string;
    type: 'internal' | 'external';
    status: 'active' | 'inactive';
  };
  'app.app_user': { id: string; status: 'active' | 'disabled' };
};

/**
 * In the transaction of the tenant the job CLAIMS, which sees that tenant and its members alone:
 * a claim that is wrong finds nothing. The status is that of now, not of when the event was made.
 *
 * @throws JobRejectedError
 */
export async function verifyAgainstDatabase(
  tx: TenantTx,
  { tenantId, actor }: EventEnvelope,
): Promise<void> {
  const db = tx.$extendTables<Tables>();
  const tenant = await db
    .selectFrom('app.tenant')
    .select('status')
    .where('id', '=', tenantId)
    .executeTakeFirst();
  if (!tenant) throw new JobRejectedError('unknown-tenant');
  if (tenant.status !== 'active') throw new JobRejectedError('tenant-suspended');
  if (actor.type !== 'human') return;
  const member = await db
    .selectFrom('app.membership as m')
    .innerJoin('app.app_user as u', 'u.id', 'm.user_id')
    .select(['m.type', 'm.status', 'u.status as person_status'])
    .where('m.id', '=', actor.membershipId)
    .where('m.user_id', '=', actor.userId)
    .executeTakeFirst();
  if (!member) throw new JobRejectedError('no-membership');
  // As at sign-in: it gives no access yet.
  if (member.type !== 'internal') throw new JobRejectedError('membership-external');
  if (member.status !== 'active') throw new JobRejectedError('membership-inactive');
  if (member.person_status !== 'active') throw new JobRejectedError('person-disabled');
}
