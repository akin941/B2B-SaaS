/** One job, from what the queue handed over to what the queue is told. */
import { TenantTxOutcomeUnknownError, type Db, type TenantTx } from '@aibos/db';
import { DbCheckError, issueTenantContext } from '@aibos/db/bootstrap';
import type { Consumer } from '../consumer.ts';
import { JobRejectedError, type RejectReason } from './reject.ts';
import { parseJob, verifyAgainstDatabase } from './verify.ts';

type Tables = {
  'app.processed_event': { tenant_id: string; consumer: string; event_id: string };
};

export type FailureReason =
  /** The handler, or a statement of it. */
  | 'handler-failed'
  /** The COMMIT was sent and never answered: it may have been done. The next delivery finds out. */
  | 'outcome-unknown'
  | 'database-unavailable'
  | 'database-check-failed';

export type Outcome =
  | { readonly kind: 'done' }
  /** An earlier delivery had done it; the handler was not called. */
  | { readonly kind: 'duplicate' }
  | { readonly kind: 'rejected'; readonly reason: RejectReason }
  | { readonly kind: 'failed'; readonly reason: FailureReason; readonly error: unknown };

/** `false` where the row is there. Waits for another transaction that is writing the same one. */
async function mark(
  tx: TenantTx,
  row: { tenant_id: string; consumer: string; event_id: string },
): Promise<boolean> {
  const { numInsertedOrUpdatedRows } = await tx
    .$extendTables<Tables>()
    .insertInto('app.processed_event')
    .values(row)
    .onConflict((conflict) => conflict.columns(['tenant_id', 'consumer', 'event_id']).doNothing())
    .executeTakeFirstOrThrow();
  return numInsertedOrUpdatedRows === 1n;
}

function failureReason(error: unknown): FailureReason {
  if (error instanceof DbCheckError) {
    return error.check === 'connection' ? 'database-unavailable' : 'database-check-failed';
  }
  return error instanceof TenantTxOutcomeUnknownError ? 'outcome-unknown' : 'handler-failed';
}

/**
 * Never rejects. Whatever is not certain ends in another delivery with the same event id, and the
 * row in `app.processed_event` decides what that one does. It is not looked for but inserted: that
 * waits for a transaction which is still open on the server, also one whose COMMIT nobody heard the
 * end of, so there is no moment in which both would do the work.
 */
export async function processJob(db: Db, consumer: Consumer, data: unknown): Promise<Outcome> {
  try {
    const { envelope, payload } = parseJob(data, consumer);
    const { tenantId, actor, requestId, eventId } = envelope;
    // Issued for what the job claims, because only that tenant's own transaction can tell whether
    // it is true. Nothing but the check below runs in it before that is known.
    const ctx = issueTenantContext(db, { tenantId, actor, requestId });
    return await db.withTenantTx(ctx, async (tx): Promise<Outcome> => {
      await verifyAgainstDatabase(tx, envelope);
      const row = { tenant_id: tenantId, consumer: consumer.name, event_id: eventId };
      if (!(await mark(tx, row))) return { kind: 'duplicate' };
      await consumer.handle(tx, ctx, payload);
      return { kind: 'done' };
    });
  } catch (error) {
    if (error instanceof JobRejectedError) return { kind: 'rejected', reason: error.reason };
    return { kind: 'failed', reason: failureReason(error), error };
  }
}
