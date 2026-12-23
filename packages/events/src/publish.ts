/** Publishing an event in the transaction of the change it reports. */
import {
  EventEnvelope,
  isDefinedEvent,
  newId,
  type EventDefinition,
  type EventId,
  type PayloadOf,
  type TenantContext,
} from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { sql } from 'kysely';
import { actorProblem } from './actors.ts';
import { fitsInJob, MAX_JOB_BYTES } from './size.ts';

/** The event was not published, and the change it belongs to must not be committed either. */
export class EventPublishError extends Error {
  override readonly name: string = 'EventPublishError';
}

/** The event is longer than a job may be: it carries data, where it should carry an id. */
export class EventTooLargeError extends EventPublishError {
  override readonly name = 'EventTooLargeError';
}

/** What a job takes from its queue, and nothing else of it. */
interface Settings {
  policy: string;
  retry_limit: number;
  retry_delay: number;
  retry_backoff: boolean;
  retry_delay_max: number | null;
  expire_seconds: number;
  deletion_seconds: number;
  dead_letter: string | null;
  heartbeat_seconds: number | null;
}
const SETTINGS = [
  ...(['policy', 'retry_limit', 'retry_delay', 'retry_backoff', 'retry_delay_max'] as const),
  ...(['expire_seconds', 'deletion_seconds', 'dead_letter', 'heartbeat_seconds'] as const),
] as const satisfies readonly (keyof Settings)[];

// A type, not an interface: Kysely wants an index signature.
type Tables = {
  'pgboss.subscription': { event: string; name: string };
  'pgboss.queue': Settings & { name: string; retention_seconds: number };
  'pgboss.job_common': Settings & { id: string; name: string; data: unknown; keep_until: Date };
};

/**
 * Publishes `event` to every consumer that has subscribed to it, in the open transaction: the jobs
 * are there exactly when the change is. With no consumer it does nothing. Tenant, actor and request
 * are those of `ctx`, which has to be the context of `tx`: the database refuses any other.
 *
 * This is the insert of the job library (its `publish`, version 12.43.0), built by Kysely because a
 * tenant transaction runs nothing else. test/publish-pin.db.test.ts holds the two together, row by
 * row. Three things differ, all on purpose: it is one statement for all consumers; it does not give
 * way to a row that is there already (`ON CONFLICT DO NOTHING` would lose the event and say
 * nothing); and it asks for nothing back, so that app_runtime needs no right to read a job.
 *
 * @throws EventPublishError for an event not made by `defineEvent`, a payload that is not the
 * event's, or an actor that no worker would accept. It names fields, never values
 * @throws EventTooLargeError for an event of more than `MAX_JOB_BYTES`, as the database writes it
 */
export async function publishEvent<E extends EventDefinition>(
  tx: TenantTx,
  ctx: TenantContext,
  event: E,
  payload: PayloadOf<E>,
): Promise<EventId> {
  if (!isDefinedEvent(event)) throw new EventPublishError('Not an event of defineEvent');
  // Here the change can still be refused; in the worker the event would only be lost to it.
  const problem = actorProblem(ctx.actor);
  if (problem) throw new EventPublishError(`An event cannot come from this actor: ${problem}`);
  const parsed = event.payload.safeParse(payload);
  if (!parsed.success) {
    const fields = parsed.error.issues.map(({ path }) => path.join('.') || 'payload');
    throw new EventPublishError(`Wrong payload: ${[...new Set(fields)].join(', ')}`);
  }
  const { tenantId, actor, requestId } = ctx;
  const envelope = EventEnvelope.parse({
    ...{ eventId: newId(), type: event.type, version: event.version },
    ...{ tenantId, actor, requestId },
    ...{ occurredAt: new Date().toISOString(), payload: parsed.data },
  });
  const data = JSON.stringify(envelope);
  if (!fitsInJob(data)) {
    throw new EventTooLargeError(
      `${event.type} is longer than ${String(MAX_JOB_BYTES)} bytes: an event carries ids, not data`,
    );
  }
  await tx
    .$extendTables<Tables>()
    .insertInto('pgboss.job_common')
    .columns(['id', 'name', 'data', 'keep_until', ...SETTINGS])
    .expression((eb) =>
      eb
        .selectFrom('pgboss.subscription as s')
        .innerJoin('pgboss.queue as q', 'q.name', 's.name')
        .select([
          // One job per consumer: the id is unique within a queue.
          sql<string>`${envelope.eventId}::uuid`.as('id'),
          'q.name',
          sql`${data}::jsonb`.as('data'),
          sql<Date>`now() + q.retention_seconds * interval '1 second'`.as('keep_until'),
          ...SETTINGS.map((column) => `q.${column}` as const),
        ])
        .where('s.event', '=', event.type),
    )
    .execute();
  return envelope.eventId;
}
