/**
 * Which modules a tenant may use and has switched on: `app.entitlement` and `app.module_state`,
 * which this package alone writes. The application reads the first and switches the second; the
 * first is written by the operator alone (operator.ts). Each function runs in the caller's
 * transaction, and each change writes its audit event with it. Who may switch a module is not
 * decided here (A2-03).
 */
import { diffFields, recordAudit, type FieldClass } from '@aibos/audit';
import { AppError, newId, type TenantContext } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { sql, type Generated } from 'kysely';
import { z } from 'zod';

export type ModuleStateValue = 'enabled' | 'disabled';

// Types, not interfaces: Kysely wants an index signature.
type Tables = {
  'app.module': { key: string; kind: 'core' | 'optional'; removed_at: Date | null };
  'app.entitlement': { module_key: string; id: string; valid_from: Date; valid_to: Date | null };
  'app.module_state': {
    tenant_id: string;
    id: string;
    module_key: string;
    state: ModuleStateValue;
    version: number;
    enabled_at: Date | null;
    updated_at: Generated<Date>;
  };
};

const tables = (tx: TenantTx) => tx.$extendTables<Tables>();

export interface Entitlement {
  readonly moduleKey: string;
  readonly validFrom: Date;
  /** `null`: no end. */
  readonly validTo: Date | null;
  readonly limits: Readonly<Record<string, number>>;
  readonly version: number;
}

export interface ModuleState {
  readonly moduleKey: string;
  readonly state: ModuleStateValue;
  /** When it was last switched on; `null` where it never was. */
  readonly enabledAt: Date | null;
  readonly version: number;
}

/** `null`: there is no row yet. */
export const expectedVersion = z.int().positive().max(2_147_483_647).nullable();
export const moduleKey = z
  .string()
  .max(63)
  .regex(/^[a-z][a-z0-9_]*$/);
const Switch = z.strictObject({ moduleKey, expectedVersion });
export type ModuleSwitch = z.input<typeof Switch>;

export function parsed<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const fields = [...new Set(result.error.issues.map(({ path }) => path.join('.') || 'input'))];
  throw new AppError('VALIDATION_FAILED', { fields: fields.join(',') });
}

/**
 * @throws AppError NOT_FOUND for a module that does not exist or is removed, VALIDATION_FAILED for a core one:
 * it needs no entitlement and cannot be switched off
 */
async function optionalModule(tx: TenantTx, key: string): Promise<void> {
  const found = await tables(tx)
    .selectFrom('app.module')
    .select('kind')
    .where('key', '=', key)
    .where('removed_at', 'is', null)
    .executeTakeFirst();
  if (!found) throw new AppError('NOT_FOUND');
  if (found.kind === 'core') throw new AppError('VALIDATION_FAILED', { reason: 'module.core' });
}

const STATE = ['id', 'module_key', 'state', 'enabled_at', 'version'] as const;

export interface EntitlementRow {
  readonly id: string;
  readonly module_key: string;
  readonly valid_from: Date;
  readonly valid_to: Date | null;
  readonly limits: Record<string, number>;
  readonly version: number;
}
type StateRow = Pick<
  Tables['app.module_state'],
  'id' | 'module_key' | 'state' | 'enabled_at' | 'version'
>;

export const entitlementOf = (row: EntitlementRow): Entitlement => ({
  moduleKey: row.module_key,
  validFrom: row.valid_from,
  validTo: row.valid_to,
  limits: row.limits,
  version: row.version,
});

const stateOf = (row: StateRow): ModuleState => ({
  moduleKey: row.module_key,
  state: row.state,
  enabledAt: row.enabled_at,
  version: row.version,
});

export const AUDITED: Readonly<Record<string, FieldClass>> = {
  moduleKey: 'normal',
  validFrom: 'normal',
  validTo: 'normal',
  limits: 'normal',
  state: 'normal',
  enabledAt: 'normal',
  version: 'normal',
};

/** Limits as one text, keys in order: the audit keeps no object. */
export const audited = (value: Entitlement | ModuleState | null): object | null =>
  value &&
  ('limits' in value
    ? { ...value, limits: JSON.stringify(Object.entries(value.limits).sort()) }
    : value);

async function record(
  tx: TenantTx,
  ctx: TenantContext,
  change: {
    readonly actionKey: string;
    readonly id: string;
    readonly before: ModuleState | null;
    readonly after: ModuleState;
  },
): Promise<void> {
  const { actionKey, id, before, after } = change;
  await recordAudit(tx, ctx, {
    actionKey,
    actionVersion: 1,
    resourceType: 'module_state',
    resourceId: id,
    outcome: 'succeeded',
    // Which module, also where it is not what changed.
    reason: after.moduleKey,
    fieldChanges: diffFields(audited(before), audited(after), AUDITED),
  });
}

/** The version that the caller has seen is the one that is there, or there is nothing, as said. */
function assertSeen(row: { version: number } | undefined, expected: number | null): void {
  if ((row?.version ?? null) !== expected) throw new AppError('VERSION_CONFLICT');
}

/** By the clock of the database: the start of the transaction. */
const entitledNow = sql<boolean>`valid_from <= now() AND (valid_to IS NULL OR now() < valid_to)`;

async function switchModule(
  tx: TenantTx,
  ctx: TenantContext,
  input: ModuleSwitch,
  state: ModuleStateValue,
): Promise<ModuleState> {
  const data = parsed(Switch, input);
  await optionalModule(tx, data.moduleKey);
  const row = await tables(tx)
    .selectFrom('app.module_state')
    .select(STATE)
    .where('module_key', '=', data.moduleKey)
    .forNoKeyUpdate()
    .executeTakeFirst();
  assertSeen(row, data.expectedVersion);
  if (row?.state === state) {
    throw new AppError('CONFLICT', { reason: `module.already_${state}` });
  }
  if (state === 'enabled') {
    const entitled = await tables(tx)
      .selectFrom('app.entitlement')
      .select('id')
      .where('module_key', '=', data.moduleKey)
      .where(entitledNow)
      .executeTakeFirst();
    if (!entitled) throw new AppError('CONFLICT', { reason: 'module.not_entitled' });
  }
  const enabled = state === 'enabled' ? { enabled_at: sql<Date>`now()` } : {};
  const next = row
    ? await tables(tx)
        .updateTable('app.module_state')
        .set({ state, ...enabled, version: row.version + 1, updated_at: sql<Date>`now()` })
        .where('id', '=', row.id)
        .returning(STATE)
        .executeTakeFirst()
    : await tables(tx)
        .insertInto('app.module_state')
        .values({
          ...{ tenant_id: ctx.tenantId, id: newId(), module_key: data.moduleKey, state },
          enabled_at: state === 'enabled' ? sql<Date>`now()` : null,
          version: 1,
        })
        .onConflict((conflict) => conflict.columns(['tenant_id', 'module_key']).doNothing())
        .returning(STATE)
        .executeTakeFirst();
  if (!next) throw new AppError('VERSION_CONFLICT');
  const after = stateOf(next);
  await record(tx, ctx, {
    actionKey: state === 'enabled' ? 'platform.module.enable' : 'platform.module.disable',
    id: next.id,
    before: row ? stateOf(row) : null,
    after,
  });
  return after;
}

/**
 * @throws AppError as `optionalModule`; VERSION_CONFLICT where the row is not as `expectedVersion`
 * says; CONFLICT where the module is not entitled now, or is enabled already
 */
export const enableModule = (
  tx: TenantTx,
  ctx: TenantContext,
  input: ModuleSwitch,
): Promise<ModuleState> => switchModule(tx, ctx, input, 'enabled');

/** As `enableModule`, without the question of an entitlement: switching off is always allowed. */
export const disableModule = (
  tx: TenantTx,
  ctx: TenantContext,
  input: ModuleSwitch,
): Promise<ModuleState> => switchModule(tx, ctx, input, 'disabled');

/**
 * The modules that the tenant of the transaction can use now, by key: the core ones, and of the
 * others those that are entitled now and enabled.
 */
export async function usableModules(tx: TenantTx): Promise<string[]> {
  const rows = await tables(tx)
    .selectFrom('app.module')
    .select('key')
    .where('removed_at', 'is', null)
    .where((eb) =>
      eb.or([
        eb('kind', '=', 'core'),
        eb.and([
          eb('key', 'in', eb.selectFrom('app.entitlement').select('module_key').where(entitledNow)),
          eb(
            'key',
            'in',
            eb.selectFrom('app.module_state').select('module_key').where('state', '=', 'enabled'),
          ),
        ]),
      ]),
    )
    .execute();
  return rows.map(({ key }) => key).sort();
}
