/**
 * Writing the audit of a tenant. Who acted, for which tenant and in which request comes from the
 * tenant context alone: an entry has no such field. `actor_id` is not even passed: the database
 * writes what the transaction was opened with.
 */
import {
  MAX_ACTION_KEY_CHARS,
  MAX_PERMISSION_CHARS,
  newId,
  type Actor,
  type TenantContext,
} from '@aibos/contracts';
import { isOpenedWith, type Db, type TenantTx } from '@aibos/db';
import { z } from 'zod';
import { AuditEntryError, MAX_FIELD_CHANGES, MAX_VALUE_CHARS, type FieldChange } from './diff.ts';
import { uuid } from './uuid.ts';

export const MAX_CONTENT_REFS = 100;
/** Of `fieldChanges` and `contentRefs` together, as JSON. */
export const MAX_ENTRY_BYTES = 65_536;

export interface AuditEntry {
  readonly actionKey: string;
  readonly actionVersion: number;
  readonly resourceType: string;
  readonly resourceId?: string;
  readonly outcome: 'succeeded' | 'denied' | 'failed';
  /** A code or a permission in lower case: no free text, no address. */
  readonly reason?: string;
  /** As `diffFields` makes them. */
  readonly fieldChanges?: readonly FieldChange[];
  /** Content is referred to, never copied: a prompt, an answer, a document, a note. */
  readonly contentRefs?: readonly { readonly type: string; readonly id: string }[];
  /** An id: letters, digits, `_`, `:` and `-`. */
  readonly idempotencyKey?: string;
}

/** A name or code of ours: no space, so no sentence. */
const code = z
  .string()
  .max(MAX_ACTION_KEY_CHARS)
  .regex(/^[A-Za-z][A-Za-z0-9_.:/-]*$/);

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
/** What `diffFields` makes of a value: never an object that could carry anything under its keys. */
const value = z.union([
  scalar,
  z.array(scalar),
  z.strictObject({ length: z.int().positive(), sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
]);

/** A field path such as `name` or `lines.0.amount`: never free text. */
const field = z
  .string()
  .max(200)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*$/);

const Change = z.union([
  z.strictObject({ field, masked: z.literal(true) }),
  z.strictObject({ field, old: value, new: value }),
]);

const Entry = z.strictObject({
  actionKey: code,
  actionVersion: z.int().positive().max(2_147_483_647),
  resourceType: code,
  resourceId: uuid.optional(),
  outcome: z.enum(['succeeded', 'denied', 'failed']),
  reason: z
    .string()
    .max(MAX_PERMISSION_CHARS)
    .regex(/^[a-z][a-z0-9_.-]*$/)
    .optional(),
  fieldChanges: z.array(Change).max(MAX_FIELD_CHANGES).optional(),
  contentRefs: z
    .array(z.strictObject({ type: code, id: uuid }))
    .max(MAX_CONTENT_REFS)
    .optional(),
  idempotencyKey: z
    .string()
    .regex(/^[A-Za-z0-9_:-]{1,128}$/)
    .optional(),
});

// A type, not an interface: Kysely wants an index signature.
type Tables = {
  'app.audit_event': {
    tenant_id: string;
    id: string;
    actor_type: Actor['type'];
    on_behalf_of: string | null;
    action_key: string;
    action_version: number;
    resource_type: string;
    resource_id: string | null;
    outcome: AuditEntry['outcome'];
    reason: string | null;
    field_changes: string;
    content_refs: string;
    request_id: string;
    idempotency_key: string | null;
  };
};

/** For whom an agent acted: a user. Who acted, `actor_id`, the database writes itself. */
const onBehalfOf = (actor: Actor) =>
  actor.type === 'agent' ? (actor.onBehalfOf?.userId ?? null) : null;

function checked(entry: AuditEntry) {
  const parsed = Entry.safeParse(entry);
  if (!parsed.success) {
    // Paths and rules, never what was there.
    const where = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.code}`);
    const large = parsed.error.issues.some((issue) => issue.code === 'too_big');
    throw new AuditEntryError(large ? 'too-large' : 'invalid', where.slice(0, 5).join(', '));
  }
  for (const change of parsed.data.fieldChanges ?? []) {
    if ('masked' in change) continue;
    for (const each of [change.old, change.new]) {
      const text = typeof each === 'string' ? each : JSON.stringify(each);
      // Refused, not cut: `diffFields` has replaced a long value by its digest already.
      if (text.length > MAX_VALUE_CHARS) {
        throw new AuditEntryError('too-large', `a value of ${change.field}`);
      }
    }
  }
  const field_changes = JSON.stringify(parsed.data.fieldChanges ?? []);
  const content_refs = JSON.stringify(parsed.data.contentRefs ?? []);
  if (Buffer.byteLength(field_changes) + Buffer.byteLength(content_refs) > MAX_ENTRY_BYTES) {
    throw new AuditEntryError('too-large', `more than ${String(MAX_ENTRY_BYTES)} bytes`);
  }
  return { ...parsed.data, field_changes, content_refs };
}

/**
 * Writes one event in the transaction of the change it describes. It rejects where the event cannot
 * be written, and the transaction is then lost even if the caller catches that: a change without
 * its event is never committed.
 *
 * @throws AuditEntryError for an entry that is not acceptable; the database's error otherwise
 */
export async function recordAudit(
  tx: TenantTx,
  ctx: TenantContext,
  entry: AuditEntry,
): Promise<void> {
  const events = tx.$extendTables<Tables>();
  let row: ReturnType<typeof checked>;
  try {
    // Who acted is what the transaction was opened for, not what an object claims.
    if (!isOpenedWith(tx, ctx)) {
      throw new AuditEntryError('context', 'not the context this transaction was opened with');
    }
    row = checked(entry);
  } catch (error) {
    // A statement that the database refuses: after it the transaction commits nothing.
    await events
      .insertInto('app.audit_event')
      .defaultValues()
      .execute()
      .catch(() => undefined);
    throw error;
  }
  await events
    .insertInto('app.audit_event')
    .values({
      tenant_id: ctx.tenantId,
      id: newId(),
      actor_type: ctx.actor.type,
      on_behalf_of: onBehalfOf(ctx.actor),
      action_key: row.actionKey,
      action_version: row.actionVersion,
      resource_type: row.resourceType,
      resource_id: row.resourceId ?? null,
      outcome: row.outcome,
      reason: row.reason ?? null,
      field_changes: row.field_changes,
      content_refs: row.content_refs,
      request_id: ctx.requestId,
      idempotency_key: row.idempotencyKey ?? null,
    })
    .execute();
}

/** The operator's transaction (`withOperatorTransaction` of `@aibos/db/migrate`). */
export interface OperatorAuditQueries {
  query(text: string, values?: unknown[]): Promise<unknown>;
}

/**
 * As `recordAudit`, for the operator's command of the deployment, which has no tenant context: in
 * its transaction. The actor is the database's word, `system:operator`; it refuses the event in any
 * other transaction of the owner, and for any other tenant.
 *
 * @throws AuditEntryError for an entry that is not acceptable; the database's error otherwise
 */
export async function recordOperatorAudit(
  db: OperatorAuditQueries,
  of: { readonly tenantId: string; readonly requestId: string },
  entry: AuditEntry,
): Promise<void> {
  const row = checked(entry);
  await db.query(
    `INSERT INTO app.audit_event
       (tenant_id, id, actor_type, action_key, action_version, resource_type, resource_id,
        outcome, reason, field_changes, content_refs, request_id, idempotency_key)
     VALUES ($1, $2, 'system', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      of.tenantId,
      newId(),
      row.actionKey,
      row.actionVersion,
      row.resourceType,
      row.resourceId ?? null,
      row.outcome,
      row.reason ?? null,
      row.field_changes,
      row.content_refs,
      of.requestId,
      row.idempotencyKey ?? null,
    ],
  );
}

export type DeniedEntry = Omit<AuditEntry, 'outcome'>;

/**
 * The event of an operation that was refused, in a transaction of its own: the operation has none,
 * or it was rolled back. It never rejects: the refusal stands whether or not it could be written,
 * and `failed` is told. Not to be called inside an open transaction.
 */
export async function recordDenied(
  db: Db,
  ctx: TenantContext,
  entry: DeniedEntry,
  failed: (error: unknown) => void,
): Promise<void> {
  try {
    await db.withTenantTx(ctx, (tx) => recordAudit(tx, ctx, { ...entry, outcome: 'denied' }));
  } catch (error) {
    failed(error);
  }
}
