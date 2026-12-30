/**
 * The operator's side of `app.entitlement`: the one write of a licence. The application's roles may
 * not make it (app_runtime reads), so it runs as the owner of the schema, in a transaction of a
 * command of the deployment (`main.ts set-entitlement`).
 */
import { diffFields, recordOperatorAudit } from '@aibos/audit';
import { AppError, newId } from '@aibos/contracts';
import { z } from 'zod';
import {
  AUDITED,
  audited,
  entitlementOf,
  expectedVersion,
  moduleKey,
  parsed,
  type Entitlement,
  type EntitlementRow,
} from './modules.ts';

/**
 * A transaction of the schema's owner that was opened for one tenant, in the operator's name
 * (`withOperatorTransaction` of `@aibos/db/migrate`).
 */
export interface OperatorQueries {
  readonly tenantId: string;
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

const Limits = z
  .unknown()
  // A record drops this key without a word: what would not be stored as given is refused.
  .refine((limits) => !(limits instanceof Object && Object.hasOwn(limits, '__proto__')))
  .pipe(
    z
      .record(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), z.int().nonnegative())
      .refine((limits) => JSON.stringify(limits).length <= 512),
  );
/** Past these the database and `Date` disagree about what a moment is. */
const moment = z.date().min(new Date('2000-01-01')).max(new Date('9999-01-01'));

const NewEntitlement = z
  .strictObject({
    moduleKey,
    /**
     * Omitted on a first grant: from now, by the clock of the database. Omitted on a change: the
     * stored start stays, so that no field that nobody named opens a licence.
     */
    validFrom: moment.optional(),
    validTo: moment.nullable(),
    /** Always said, `{}` for none: a default would take away the limits that nobody named. */
    limits: Limits,
    expectedVersion,
  })
  .refine(({ validFrom, validTo }) => !validFrom || validTo === null || validTo > validFrom, {
    path: ['validTo'],
  });
export type NewEntitlement = Omit<z.input<typeof NewEntitlement>, 'limits'> & {
  readonly limits: Readonly<Record<string, number>>;
};

export interface EntitlementChange {
  /** `null`: there was no row. */
  readonly before: Entitlement | null;
  readonly after: Entitlement;
}

const COLUMNS = 'id, module_key, valid_from, valid_to, limits, version';

const rowsOf = async (db: OperatorQueries, text: string, values: unknown[]) =>
  (await db.query(text, values)).rows as unknown as EntitlementRow[];

/** `VERSION_CONFLICT`, with what is there instead, so that the operator need not guess. */
export class EntitlementConflict extends AppError {
  /** `null`: there is no row. */
  readonly current: Entitlement | null;

  constructor(current: EntitlementRow | undefined) {
    super('VERSION_CONFLICT');
    this.current = current ? entitlementOf(current) : null;
  }
}

/** The row of this module, locked until the transaction ends. */
async function currentRow(db: OperatorQueries, key: string): Promise<EntitlementRow | undefined> {
  const [row] = await rowsOf(
    db,
    `SELECT ${COLUMNS} FROM app.entitlement WHERE module_key = $1 FOR NO KEY UPDATE`,
    [key],
  );
  return row;
}

/** As `optionalModule` of modules.ts: a module that exists, and needs a licence. */
async function assertLicensable(db: OperatorQueries, key: string): Promise<void> {
  const { rows } = await db.query(
    'SELECT kind FROM app.module WHERE key = $1 AND removed_at IS NULL',
    [key],
  );
  if (!rows[0]) throw new AppError('NOT_FOUND', { field: 'module' });
  if (rows[0]['kind'] === 'core') {
    throw new AppError('VALIDATION_FAILED', { reason: 'module.core' });
  }
}

/** The row as it is after the write, or nothing where another first grant committed meanwhile. */
async function write(
  db: OperatorQueries,
  data: z.output<typeof NewEntitlement>,
  row: EntitlementRow | undefined,
): Promise<EntitlementRow | undefined> {
  const values = [data.validFrom ?? null, data.validTo, JSON.stringify(data.limits)];
  if (row) {
    const [next] = await rowsOf(
      db,
      `UPDATE app.entitlement
       SET valid_from = coalesce($1, valid_from), valid_to = $2, limits = $3,
           version = version + 1, updated_at = now()
       WHERE id = $4 RETURNING ${COLUMNS}`,
      [...values, row.id],
    );
    return next;
  }
  try {
    const [next] = await rowsOf(
      db,
      // now() is written by the database itself: a `Date` would round its microseconds.
      `INSERT INTO app.entitlement (valid_from, valid_to, limits, tenant_id, id, module_key)
       VALUES (coalesce($1, now()), $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id, module_key) DO NOTHING RETURNING ${COLUMNS}`,
      [...values, db.tenantId, newId(), data.moduleKey],
    );
    return next;
  } catch (error) {
    const { constraint } = (error ?? {}) as { constraint?: unknown };
    if (constraint !== 'entitlement_tenant_fkey') throw error;
    throw new AppError('NOT_FOUND', { field: 'tenant' });
  }
}

/**
 * Grants a module to the tenant of `db`, or changes the grant: its one period and its limits. To end
 * it, give `validTo`; a row is never removed here. The change and its audit event, in the name of
 * the operator, are of the transaction of `db`: both are committed or neither.
 * Row-level security holds every statement to that one tenant.
 *
 * @throws AppError VALIDATION_FAILED for a wrong field or a core module; NOT_FOUND for an unknown
 * or removed module or an unknown tenant; EntitlementConflict (VERSION_CONFLICT) where the row is
 * not as `expectedVersion` says
 */
export async function setEntitlement(
  db: OperatorQueries,
  input: NewEntitlement,
): Promise<EntitlementChange> {
  const data = parsed(NewEntitlement, input);
  await assertLicensable(db, data.moduleKey);
  const row = await currentRow(db, data.moduleKey);
  if ((row?.version ?? null) !== data.expectedVersion) throw new EntitlementConflict(row);
  if (data.validFrom === undefined && data.validTo !== null) {
    const start =
      row?.valid_from ?? ((await db.query('SELECT now() AS now')).rows[0]?.['now'] as Date);
    if (data.validTo <= start) throw new AppError('VALIDATION_FAILED', { fields: 'validTo' });
  }
  const next = await write(db, data, row);
  // Another first grant has committed since the look: the next statement sees it.
  if (!next) throw new EntitlementConflict(await currentRow(db, data.moduleKey));
  const before = row ? entitlementOf(row) : null;
  const after = entitlementOf(next);
  await recordOperatorAudit(
    db,
    { tenantId: db.tenantId, requestId: newId() },
    {
      actionKey: 'platform.entitlement.set',
      actionVersion: 1,
      resourceType: 'entitlement',
      resourceId: next.id,
      outcome: 'succeeded',
      // Which module, also where it is not what changed.
      reason: after.moduleKey,
      fieldChanges: diffFields(audited(before), audited(after), AUDITED),
    },
  );
  return { before, after };
}
