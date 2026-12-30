/** The tenant itself: `app.tenant`. */
import { recordAudit, type PlatformAuditEntry, type PlatformAuditPort } from '@aibos/audit';
import { createPresetRoles } from '@aibos/authz';
import { AppError, newId, TenantId } from '@aibos/contracts';
import { TenantTxAbortedError, type Db, type TenantTx } from '@aibos/db';
import { DbCheckError, issueTenantContext } from '@aibos/db/bootstrap';
import { z } from 'zod';

export type TenantStatus = 'active' | 'suspended';

// A type, not an interface: Kysely wants an index signature.
type Tables = {
  'app.tenant': {
    id: string;
    slug: string;
    name: string;
    locale: 'tr' | 'en';
    base_currency: string;
    status: TenantStatus;
    version: number;
  };
};

export interface Tenant {
  readonly id: TenantId;
  readonly slug: string;
  readonly name: string;
  readonly locale: 'tr' | 'en';
  readonly baseCurrency: string;
  readonly status: TenantStatus;
  readonly version: number;
}

const NewTenant = z.strictObject({
  /** Part of addresses, and unique across all tenants. */
  slug: z
    .string()
    .max(63)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  name: z.string().trim().min(1).max(200),
  locale: z.enum(['tr', 'en']),
  /** ISO 4217. */
  baseCurrency: z.string().regex(/^[A-Z]{3}$/),
});
export type NewTenant = z.input<typeof NewTenant>;

const COLUMNS = ['id', 'slug', 'name', 'locale', 'base_currency', 'status', 'version'] as const;

function toTenant({ id, base_currency, ...row }: Tables['app.tenant']): Tenant {
  return { ...row, id: TenantId.parse(id), baseCurrency: base_currency };
}

/**
 * Whether a failed call is known to have committed nothing: our own refusal, the gate's word for
 * it, or the server's error while the work was still running, so before the COMMIT was sent.
 * Whatever else it is, a lost connection or an outcome that the gate does not know among them,
 * nobody knows.
 */
function nothingCommitted(error: unknown, workDone: boolean): boolean {
  if (
    error instanceof AppError ||
    error instanceof TenantTxAbortedError ||
    error instanceof DbCheckError
  ) {
    return true;
  }
  // Only an error of the server has a severity: a Node code such as EPIPE has five letters too.
  const { severity, code } = (error ?? {}) as { severity?: unknown; code?: unknown };
  const fromServer = typeof severity === 'string' && typeof code === 'string';
  return !workDone && fromServer && /^[0-9A-Z]{5}$/.test(code);
}

/** The platform event of a result: what has happened stays so, whether or not it can be written. */
async function resultOf(audit: PlatformAuditPort, entry: PlatformAuditEntry): Promise<void> {
  try {
    await audit.record(entry);
  } catch (error) {
    audit.lost(error);
  }
}

/**
 * Creates a tenant, as our own code acting for nobody. Who may ask for it is the caller's to check.
 *
 * The platform event and the tenant are written through two gates and cannot share a transaction:
 * `requested` first, then the tenant with its own audit event, then `succeeded` or `failed`, all
 * with one request id (README.md). Not to be called inside an open transaction.
 *
 * @throws AppError VALIDATION_FAILED naming the first wrong field; CONFLICT where the slug is taken;
 * whatever `audit.record` rejects with for `requested`, and then there is no tenant
 */
export async function provisionTenant(
  db: Db,
  audit: PlatformAuditPort,
  input: NewTenant,
): Promise<Tenant> {
  const parsed = NewTenant.safeParse(input);
  if (!parsed.success) {
    throw new AppError('VALIDATION_FAILED', {
      field: parsed.error.issues[0]?.path.join('.') ?? '',
    });
  }
  const { baseCurrency, ...values } = parsed.data;
  const id = newId();
  const context = issueTenantContext(db, {
    tenantId: id,
    actor: { type: 'system', name: 'tenant-provisioning' },
    requestId: newId(),
  });
  const event = { eventKey: 'tenant.provisioned', requestId: context.requestId } as const;
  await audit.record({ ...event, outcome: 'requested' });
  let tenant: Tenant;
  /** From here on a server's error can only be that of the COMMIT. */
  let workDone = false;
  try {
    tenant = await db.withTenantTx(context, async (tx) => {
      const row = await tx
        .$extendTables<Tables>()
        .insertInto('app.tenant')
        .values({ ...values, id, base_currency: baseCurrency, status: 'active', version: 1 })
        .onConflict((conflict) => conflict.column('slug').doNothing())
        .returning(COLUMNS)
        .executeTakeFirst();
      if (!row) throw new AppError('CONFLICT', { field: 'slug' });
      await recordAudit(tx, context, {
        actionKey: 'tenant.provision',
        actionVersion: 1,
        resourceType: 'tenant',
        resourceId: id,
        outcome: 'succeeded',
      });
      // With the tenant or not at all. Nobody holds them yet: there is no member.
      await createPresetRoles(tx, context);
      workDone = true;
      return toTenant(row);
    });
  } catch (error) {
    if (nothingCommitted(error, workDone)) {
      const conflict = error instanceof AppError && error.code === 'CONFLICT';
      const reasonCode = conflict ? 'conflict' : 'error';
      await resultOf(audit, { ...event, outcome: 'failed', reasonCode });
    }
    throw error;
  }
  await resultOf(audit, { ...event, outcome: 'succeeded' });
  return tenant;
}

/**
 * The tenant this transaction is for.
 *
 * @throws AppError NOT_FOUND where the context names a tenant that does not exist
 */
export async function getCurrentTenant(tx: TenantTx): Promise<Tenant> {
  // No condition: row-level security shows a tenant itself and no other.
  const row = await tx
    .$extendTables<Tables>()
    .selectFrom('app.tenant')
    .select(COLUMNS)
    .executeTakeFirst();
  if (!row) throw new AppError('NOT_FOUND');
  return toTenant(row);
}
