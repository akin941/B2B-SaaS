/**
 * The changes of the organization tree. Each runs in the caller's transaction, checks the rules
 * before it writes, and writes one audit event with its change (README.md).
 */
import { diffFields, recordAudit, type FieldClass } from '@aibos/audit';
import { AppError, newId, type TenantContext } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { sql } from 'kysely';
import { z } from 'zod';
import { ARCHIVING, asTreeError, PLACING, refused, type OnArchived } from './errors.ts';
import { isSameName, normalizedName } from './names.ts';
import { NODE_TYPES, NodeView, RANK } from './node.ts';
import { parsedInput, type Operation } from './operation.ts';
import type { OrganizationTables, OrgNodeStatus, OrgNodeType } from './tables.ts';

const nodes = (tx: TenantTx) => tx.$extendTables<OrganizationTables>();

const COLUMNS = [
  'id',
  'type',
  'name',
  'status',
  'parent_id',
  'tax_number',
  'country',
  'version',
] as const;

interface Row {
  readonly id: string;
  readonly type: OrgNodeType;
  readonly name: string;
  readonly status: OrgNodeStatus;
  readonly parent_id: string | null;
  readonly tax_number: string | null;
  readonly country: string | null;
  readonly version: number;
}

const view = ({ id, type, name, status, parent_id, version }: Row): NodeView => ({
  ...{ id, type, parentId: parent_id, name, status, version },
});

/** For how long a command waits, in all, for another tree change of its tenant. */
const TREE_WAIT_MS = 1_000;

/**
 * One tree change of a tenant at a time, until the caller's transaction ends. A legal entity has no
 * parent row to lock, and two names that differ in case only are no conflict to the database. Asked
 * for and asked again, never queued for: a waiting command holds a connection of the pool that all
 * tenants share, so it gives up soon, before it has read or written anything.
 *
 * @throws AppError VERSION_CONFLICT where another change still runs after `TREE_WAIT_MS`
 */
async function lockTree(tx: TenantTx, ctx: TenantContext): Promise<void> {
  const key = `organization.tree:${ctx.tenantId}`;
  const until = performance.now() + TREE_WAIT_MS;
  for (let pause = 10; ; pause = Math.min(pause * 2, 100)) {
    const { rows } = await sql<{ locked: boolean }>`
      SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS locked`.execute(tx);
    if (rows[0]?.locked === true) return;
    const left = until - performance.now();
    if (left <= 0) throw new AppError('VERSION_CONFLICT');
    await new Promise((resolve) => setTimeout(resolve, Math.min(pause, left)));
  }
}

/** `share`: a parent stays as it is read. `change`: this node is updated. `end`: it is archived. */
type Lock = 'share' | 'change' | 'end';

/**
 * The rows of these ids, locked against writers that do not take the tree lock too, the lowest id
 * first. An id of another tenant and one that does not exist give nothing alike.
 */
async function locked(
  tx: TenantTx,
  wanted: readonly (readonly [id: string, lock: Lock])[],
): Promise<Map<string, Row>> {
  // The database gives ids in lower case. Of one id named twice the later, stronger lock counts.
  const locks = new Map(wanted.map(([id, lock]) => [id.toLowerCase(), lock]));
  const found = new Map<string, Row>();
  for (const id of [...locks.keys()].sort()) {
    const query = nodes(tx).selectFrom('app.org_node').select(COLUMNS).where('id', '=', id);
    const lock = locks.get(id);
    const row = await (
      lock === 'share'
        ? query.forShare()
        : lock === 'end'
          ? query.forUpdate()
          : query.forNoKeyUpdate()
    ).executeTakeFirst();
    if (row) found.set(id, row);
  }
  return found;
}

/** @throws AppError `NOT_FOUND`, with nothing that tells why. */
function present(rows: ReadonlyMap<string, Row>, id: string): Row {
  const row = rows.get(id.toLowerCase());
  if (!row) throw new AppError('NOT_FOUND');
  return row;
}

/** The node, if it is the version that the caller has seen and may still be changed. */
function changeable(row: Row, expectedVersion: number): Row {
  if (row.version !== expectedVersion) throw new AppError('VERSION_CONFLICT');
  if (row.status === 'archived') throw refused('org.node_archived');
  return row;
}

function assertParent(type: OrgNodeType, parent: Row): void {
  if (RANK[parent.type] >= RANK[type]) throw refused('org.parent_rank');
  if (parent.status === 'archived') throw refused('org.parent_archived');
}

function checkedName(raw: string): string {
  const name = normalizedName(raw);
  if (name === null) throw refused('org.name');
  return name;
}

/** Among the active nodes of one parent, or of the legal entities. Under the tree lock only. */
async function assertNameFree(
  tx: TenantTx,
  parentId: string | null,
  name: string,
  self?: string,
): Promise<void> {
  const siblings = await nodes(tx)
    .selectFrom('app.org_node')
    .select(['id', 'name'])
    .where('parent_id', parentId === null ? 'is' : '=', parentId)
    .where('status', '=', 'active')
    .execute();
  if (siblings.some((other) => other.id !== self && isSameName(other.name, name))) {
    throw refused('org.name_taken');
  }
}

/** The update of one node, one version further. */
async function updated(
  tx: TenantTx,
  row: Row,
  change: Partial<Pick<Row, 'name' | 'status' | 'parent_id'>> & { parent_type?: OrgNodeType },
): Promise<Row> {
  const next = await nodes(tx)
    .updateTable('app.org_node')
    .set({ ...change, version: row.version + 1, updated_at: sql<Date>`now()` })
    .where('id', '=', row.id)
    .where('version', '=', row.version)
    .returning(COLUMNS)
    .executeTakeFirst();
  if (!next) throw new AppError('VERSION_CONFLICT');
  return next;
}

/** A sole trader's tax number can name a person: the audit says only that it was set. */
const AUDITED: Readonly<Record<string, FieldClass>> = {
  type: 'normal',
  parentId: 'normal',
  name: 'normal',
  status: 'normal',
  version: 'normal',
  country: 'normal',
  taxNumber: 'sensitive',
};

const audited = (row: Row) => ({
  ...{ type: row.type, parentId: row.parent_id, name: row.name, status: row.status },
  ...{ version: row.version, country: row.country, taxNumber: row.tax_number },
});

interface Change {
  readonly before: Row | null;
  readonly after: Row;
}

function command<I extends z.ZodType>(
  id: string,
  input: I,
  apply: (tx: TenantTx, data: z.output<I>, ctx: TenantContext) => Promise<Change>,
  onArchived: OnArchived = PLACING,
): Operation<I, typeof NodeView> {
  const version = 1;
  return Object.freeze({
    id,
    version,
    permission: 'organization.node.manage',
    input,
    output: NodeView,
    execute: async (tx: TenantTx, ctx: TenantContext, given: z.input<I>) => {
      const data = parsedInput(input, given);
      try {
        await lockTree(tx, ctx);
        const { before, after } = await apply(tx, data, ctx);
        await recordAudit(tx, ctx, {
          actionKey: id,
          actionVersion: version,
          resourceType: 'org_node',
          resourceId: after.id,
          outcome: 'succeeded',
          fieldChanges: diffFields(before && audited(before), audited(after), AUDITED),
        });
        return view(after);
      } catch (error) {
        throw asTreeError(error, onArchived);
      }
    },
  });
}

/**
 * A name as it arrives. No length here: a long one is refused by `normalizedName`, with the same
 * reason as any other bad name; the request body limit bounds it over HTTP.
 */
const name = z.string();
const expectedVersion = z.int().positive().max(2_147_483_647);
const MAX_TAX_NUMBER_CHARS = 50;

export const createNode = command(
  'organization.node.create',
  z.strictObject({
    type: z.enum(NODE_TYPES),
    /** `null` for a legal entity only. */
    parentId: z.uuid().nullable(),
    name,
    taxNumber: z.string().optional(),
    country: z.string().optional(),
  }),
  async (tx, data, ctx) => {
    const { type, parentId } = data;
    let parent: Row | undefined;
    if (parentId !== null) {
      parent = present(await locked(tx, [[parentId, 'share']]), parentId);
      assertParent(type, parent);
    } else if (type !== 'legal_entity') {
      throw refused('org.parent_required');
    }
    const given = checkedName(data.name);
    if (type !== 'legal_entity' && (data.taxNumber ?? data.country) !== undefined) {
      throw refused('org.legal_entity_only');
    }
    // As given after trimming: the core knows no country's checksum.
    const taxNumber = data.taxNumber?.trim();
    if (taxNumber !== undefined) {
      const length = Array.from(taxNumber).length;
      if (length === 0 || length > MAX_TAX_NUMBER_CHARS || /\p{C}/u.test(taxNumber)) {
        throw refused('org.tax_number');
      }
    }
    const country = data.country?.trim();
    if (country !== undefined && !/^[A-Z]{2}$/.test(country)) throw refused('org.country');
    await assertNameFree(tx, parent?.id ?? null, given);
    const after = await nodes(tx)
      .insertInto('app.org_node')
      .values({
        tenant_id: ctx.tenantId,
        id: newId(),
        type,
        name: given,
        status: 'active',
        parent_id: parent?.id ?? null,
        parent_type: parent?.type ?? null,
        tax_number: taxNumber ?? null,
        country: country ?? null,
        version: 1,
      })
      .returning(COLUMNS)
      .executeTakeFirstOrThrow();
    return { before: null, after };
  },
);

export const renameNode = command(
  'organization.node.rename',
  z.strictObject({ id: z.uuid(), expectedVersion, name }),
  async (tx, data) => {
    const row = present(await locked(tx, [[data.id, 'change']]), data.id);
    const before = changeable(row, data.expectedVersion);
    const next = checkedName(data.name);
    await assertNameFree(tx, before.parent_id, next, before.id);
    return { before, after: await updated(tx, before, { name: next }) };
  },
);

/** The subtree goes with the node: its children name the node, not its parent. */
export const moveNode = command(
  'organization.node.move',
  z.strictObject({ id: z.uuid(), expectedVersion, newParentId: z.uuid().nullable() }),
  async (tx, data) => {
    const { id, newParentId } = data;
    const rows = await locked(tx, [
      ...(newParentId === null ? [] : ([[newParentId, 'share']] as const)),
      [id, 'change'],
    ]);
    const row = present(rows, id);
    const parent = newParentId === null ? null : present(rows, newParentId);
    const before = changeable(row, data.expectedVersion);
    if (before.type === 'legal_entity') throw refused('org.root_fixed');
    if (parent === null) throw refused('org.parent_required');
    // Under its own descendant too: every descendant ranks below the node.
    assertParent(before.type, parent);
    await assertNameFree(tx, parent.id, before.name, before.id);
    // The parent's type is what was read under the lock, never what a caller says.
    const after = await updated(tx, before, { parent_id: parent.id, parent_type: parent.type });
    return { before, after };
  },
);

export const archiveNode = command(
  'organization.node.archive',
  z.strictObject({ id: z.uuid(), expectedVersion }),
  async (tx, data) => {
    const row = present(await locked(tx, [[data.id, 'end']]), data.id);
    const before = changeable(row, data.expectedVersion);
    // Read after the lock: what was being added under the node has committed or is not there.
    const child = await nodes(tx)
      .selectFrom('app.org_node')
      .select('id')
      .where('parent_id', '=', before.id)
      .where('status', '=', 'active')
      .limit(1)
      .executeTakeFirst();
    if (child) throw refused('org.has_active_children');
    const member = await nodes(tx)
      .selectFrom('app.membership')
      .select('id')
      .where('home_node_id', '=', before.id)
      .where('status', '=', 'active')
      .limit(1)
      .executeTakeFirst();
    if (member) throw refused('org.has_active_members');
    return { before, after: await updated(tx, before, { status: 'archived' }) };
  },
  ARCHIVING,
);
