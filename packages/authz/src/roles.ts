/**
 * The changes of the roles of a tenant. Each runs in the caller's transaction, checks the rules
 * before it writes, and writes its audit event with its change. Who may call them is not decided
 * here (A2-03).
 */
import { AppError, isSameName, newId, normalizedName, type TenantContext } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { sql } from 'kysely';
import { z } from 'zod';
import { SCOPES } from './catalogue.ts';
import { asRoleError, refused } from './errors.ts';
import { deleteGrants, grantsOf, insertGrants, recordRole, tables } from './grants.ts';
import { lockRoles } from './lock.ts';
import { parsedInput, type Operation } from './operation.ts';
import { isPermissionKey } from './permission.ts';
import { presetByKey, SYSTEM_PRESETS, type Grant, type Preset } from './presets.ts';
import type { RoleStatus } from './tables.ts';

const COLUMNS = ['id', 'preset_key', 'name', 'description', 'status', 'version'] as const;

interface Row {
  readonly id: string;
  readonly preset_key: string | null;
  readonly name: string;
  readonly description: string;
  readonly status: RoleStatus;
  readonly version: number;
}

const GrantSchema = z.strictObject({
  permission: z.custom<Grant['permission']>(isPermissionKey),
  scope: z.enum(SCOPES),
});

export const RoleView = z.strictObject({
  id: z.uuid(),
  presetKey: z.string().nullable(),
  name: z.string(),
  description: z.string(),
  status: z.enum(['active', 'archived']),
  version: z.int(),
  grants: z.array(GrantSchema),
});
export type RoleView = z.infer<typeof RoleView>;

const view = (row: Row, grants: readonly Grant[]): RoleView => ({
  ...{ id: row.id, presetKey: row.preset_key, name: row.name, description: row.description },
  ...{ status: row.status, version: row.version, grants: [...grants] },
});

const audited = ({ preset_key, name, description, status, version }: Row) => ({
  ...{ presetKey: preset_key, name, description, status, version },
});

/** The role, locked by the lock of the tenant, if it is the version that the caller has seen. */
async function changeable(tx: TenantTx, id: string, expectedVersion: number): Promise<Row> {
  const row = await tables(tx)
    .selectFrom('app.role')
    .select(COLUMNS)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row) throw new AppError('NOT_FOUND');
  if (row.version !== expectedVersion) throw new AppError('VERSION_CONFLICT');
  if (row.status === 'archived') throw refused('role.archived');
  return row;
}

/** A preset is what the code says: a tenant copies it, and does not edit it. */
function own(row: Row): Row {
  if (row.preset_key !== null) throw refused('role.preset_fixed');
  return row;
}

async function updated(
  tx: TenantTx,
  row: Row,
  change: Partial<Pick<Row, 'name' | 'description' | 'status'>> = {},
): Promise<Row> {
  const next = await tables(tx)
    .updateTable('app.role')
    .set({ ...change, version: row.version + 1, updated_at: sql<Date>`now()` })
    .where('id', '=', row.id)
    .where('version', '=', row.version)
    .returning(COLUMNS)
    .executeTakeFirst();
  if (!next) throw new AppError('VERSION_CONFLICT');
  return next;
}

function checkedName(raw: string): string {
  const name = normalizedName(raw);
  if (name === null) throw refused('role.name');
  return name;
}

const activeNames = (tx: TenantTx) =>
  tables(tx).selectFrom('app.role').select(['id', 'name']).where('status', '=', 'active').execute();

/** Among the active roles, compared as the organization tree compares. Under the lock only. */
async function assertNameFree(tx: TenantTx, name: string, self?: string): Promise<void> {
  const others = await activeNames(tx);
  if (others.some((other) => other.id !== self && isSameName(other.name, name))) {
    throw refused('role.name_taken');
  }
}

async function insertRole(
  tx: TenantTx,
  ctx: TenantContext,
  role: { presetKey: string | null; name: string; description: string },
): Promise<Row> {
  return tables(tx)
    .insertInto('app.role')
    .values({
      ...{ tenant_id: ctx.tenantId, id: newId(), preset_key: role.presetKey, name: role.name },
      ...{ description: role.description, status: 'active', version: 1 },
    })
    .returning(COLUMNS)
    .executeTakeFirstOrThrow();
}

/** Everything that a role holds and can still be granted: a removed permission is left behind. */
async function copied(
  tx: TenantTx,
  ctx: TenantContext,
  from: string,
  to: string,
): Promise<Grant[]> {
  const source = await tables(tx)
    .selectFrom('app.role')
    .select('id')
    .where('id', '=', from)
    .executeTakeFirst();
  if (!source) throw new AppError('NOT_FOUND', { field: 'copyOf' });
  return insertGrants(tx, ctx, to, await grantsOf(tx, from));
}

function command<I extends z.ZodType>(
  id: string,
  input: I,
  apply: (tx: TenantTx, data: z.output<I>, ctx: TenantContext) => Promise<RoleView>,
  assigned: 'role.assigned' | 'role.archived' = 'role.archived',
): Operation<I, typeof RoleView> {
  return Object.freeze({
    ...{ id, version: 1, permission: 'authz.role.manage' as const, input, output: RoleView },
    execute: async (tx: TenantTx, ctx: TenantContext, given: z.input<I>) => {
      const data = parsedInput(input, given);
      try {
        await lockRoles(tx);
        return await apply(tx, data, ctx);
      } catch (error) {
        throw asRoleError(error, assigned);
      }
    },
  });
}

const expectedVersion = z.int().positive().max(2_147_483_647);
/** No length here: a long name is refused by `normalizedName`, as any other bad name. */
const name = z.string();
const description = z.string().trim().max(500);

const event = (action: string, roleId: string) => ({
  ...{ actionKey: `authz.role.${action}`, actionVersion: 1, roleId },
});

export const createRole = command(
  'authz.role.create',
  z.strictObject({
    name,
    description: description.default(''),
    /**
     * Starts with the grants of this role, a preset among others. A permission that has been
     * removed since, or a scope that it no longer declares, is left out of the copy.
     */
    copyOf: z.uuid().optional(),
  }),
  async (tx, data, ctx) => {
    const given = checkedName(data.name);
    await assertNameFree(tx, given);
    const row = await insertRole(tx, ctx, {
      ...{ presetKey: null, name: given, description: data.description },
    });
    const grants = data.copyOf ? await copied(tx, ctx, data.copyOf, row.id) : [];
    await recordRole(tx, ctx, {
      ...event('create', row.id),
      ...{ before: null, after: audited(row), grantsBefore: [], grantsAfter: grants },
    });
    return view(row, grants);
  },
);

export const renameRole = command(
  'authz.role.rename',
  z.strictObject({
    ...{ id: z.uuid(), expectedVersion, name },
    description: description.optional(),
  }),
  async (tx, data, ctx) => {
    const before = own(await changeable(tx, data.id, data.expectedVersion));
    const given = checkedName(data.name);
    await assertNameFree(tx, given, before.id);
    const after = await updated(tx, before, {
      name: given,
      ...(data.description !== undefined && { description: data.description }),
    });
    const grants = await grantsOf(tx, after.id);
    await recordRole(tx, ctx, {
      ...event('rename', after.id),
      ...{ before: audited(before), after: audited(after), grantsBefore: [], grantsAfter: [] },
    });
    return view(after, grants);
  },
);

/** The whole set at once. Every grant of it is in the catalogue, or nothing changes. */
async function replaceGrants(
  tx: TenantTx,
  ctx: TenantContext,
  roleId: string,
  wanted: readonly Grant[],
): Promise<{ before: Grant[]; after: Grant[] }> {
  const before = await grantsOf(tx, roleId);
  const held = new Map(before.map(({ permission, scope }) => [permission, scope]));
  const kept = new Set(
    wanted.filter((g) => held.get(g.permission) === g.scope).map((g) => g.permission),
  );
  await deleteGrants(
    tx,
    roleId,
    before.map((g) => g.permission).filter((permission) => !kept.has(permission)),
  );
  const added = wanted.filter((g) => !kept.has(g.permission));
  const inserted = await insertGrants(tx, ctx, roleId, added);
  const left = new Set(inserted.map((g) => g.permission));
  const refusedOne = added.find((g) => !left.has(g.permission));
  if (refusedOne) throw refused('role.grant', { permission: refusedOne.permission });
  return { before, after: await grantsOf(tx, roleId) };
}

export const setRoleGrants = command(
  'authz.role.set_grants',
  z.strictObject({
    ...{ id: z.uuid(), expectedVersion },
    grants: z
      .array(GrantSchema)
      .max(1_000)
      .refine((grants) => new Set(grants.map((g) => g.permission)).size === grants.length),
  }),
  async (tx, data, ctx) => {
    const row = own(await changeable(tx, data.id, data.expectedVersion));
    const grants = await replaceGrants(tx, ctx, row.id, data.grants);
    const after = await updated(tx, row);
    await recordRole(tx, ctx, {
      ...event('set_grants', after.id),
      ...{ before: audited(row), after: audited(after) },
      ...{ grantsBefore: grants.before, grantsAfter: grants.after },
    });
    return view(after, grants.after);
  },
);

export const archiveRole = command(
  'authz.role.archive',
  z.strictObject({ id: z.uuid(), expectedVersion }),
  async (tx, data, ctx) => {
    const before = own(await changeable(tx, data.id, data.expectedVersion));
    // Whoever holds it: also an inactive member, and on an archived node. The database holds it too.
    const held = await tables(tx)
      .selectFrom('app.role_assignment')
      .select('id')
      .where('role_id', '=', before.id)
      .limit(1)
      .executeTakeFirst();
    if (held) throw refused('role.assigned');
    const after = await updated(tx, before, { status: 'archived' });
    await recordRole(tx, ctx, {
      ...event('archive', after.id),
      ...{ before: audited(before), after: audited(after), grantsBefore: [], grantsAfter: [] },
    });
    return view(after, await grantsOf(tx, after.id));
  },
  'role.assigned',
);

/**
 * Makes a preset role hold what the preset of this version holds: what `presetOffer` shows. The one
 * way a tenant's preset changes.
 */
export const takePresetGrants = command(
  'authz.role.take_preset',
  z.strictObject({ id: z.uuid(), expectedVersion }),
  async (tx, data, ctx) => {
    const row = await changeable(tx, data.id, data.expectedVersion);
    const preset = row.preset_key === null ? undefined : presetByKey(row.preset_key);
    if (!preset) throw refused('role.not_preset');
    const grants = await replaceGrants(tx, ctx, row.id, preset.grants);
    const after = await updated(tx, row);
    await recordRole(tx, ctx, {
      ...event('take_preset', after.id),
      ...{ before: audited(row), after: audited(after) },
      ...{ grantsBefore: grants.before, grantsAfter: grants.after },
    });
    return view(after, grants.after);
  },
);

/** A name for a preset role that no active role has. */
function freeName(preset: Preset, taken: readonly string[]): string {
  const free = (candidate: string) => !taken.some((other) => isSameName(other, candidate));
  if (free(preset.name)) return preset.name;
  return `${preset.name} (${preset.key} ${newId().slice(-8)})`;
}

/**
 * The preset roles that the tenant of `tx` does not have yet, with their grants. A role that is
 * there is left as it is, whatever the preset says now. A grant whose permission the database does
 * not hold (not synchronised) is left out, and offered later.
 *
 * For provisioning; the synchronisation of a deploy does the same for every tenant (sync.ts).
 * Returns the keys of the presets that were made.
 */
export async function createPresetRoles(
  tx: TenantTx,
  ctx: TenantContext,
  presets: readonly Preset[] = SYSTEM_PRESETS,
): Promise<string[]> {
  await lockRoles(tx);
  const rows = await tables(tx)
    .selectFrom('app.role')
    .select(['preset_key', 'name', 'status'])
    .execute();
  const have = new Set(rows.map((row) => row.preset_key));
  const taken = rows.filter((row) => row.status === 'active').map((row) => row.name);
  const made: string[] = [];
  for (const preset of presets) {
    if (have.has(preset.key)) continue;
    const row = await insertRole(tx, ctx, {
      presetKey: preset.key,
      name: freeName(preset, taken),
      description: preset.description,
    });
    const grants = await insertGrants(tx, ctx, row.id, preset.grants);
    await recordRole(tx, ctx, {
      ...event('create', row.id),
      ...{ before: null, after: audited(row), grantsBefore: [], grantsAfter: grants },
    });
    made.push(preset.key);
  }
  return made;
}
