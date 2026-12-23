/** The tenant itself: `app.tenant`. */
import { AppError, newId, TenantId } from '@aibos/contracts';
import type { Db, TenantTx } from '@aibos/db';
import { issueTenantContext } from '@aibos/db/bootstrap';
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
 * Creates a tenant, as our own code acting for nobody. Who may ask for it is the caller's to check.
 *
 * @throws AppError VALIDATION_FAILED naming the first wrong field; CONFLICT where the slug is taken
 */
export async function provisionTenant(db: Db, input: NewTenant): Promise<Tenant> {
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
  return db.withTenantTx(context, async (tx) => {
    const row = await tx
      .$extendTables<Tables>()
      .insertInto('app.tenant')
      .values({ ...values, id, base_currency: baseCurrency, status: 'active', version: 1 })
      .onConflict((conflict) => conflict.column('slug').doNothing())
      .returning(COLUMNS)
      .executeTakeFirst();
    if (!row) throw new AppError('CONFLICT', { field: 'slug' });
    return toTenant(row);
  });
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
