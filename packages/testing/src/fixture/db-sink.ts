/**
 * Writes fixture rows into the database, through the two gates as the application would: persons
 * as `app_auth` (`withAuthTx`), everything a tenant owns in `withTenantTx` with a system context
 * issued for that tenant. No owner, no superuser, no raw connection, one transaction per call.
 *
 * Seeded here: `tenant`, `user`, `orgNode`, `membership`. Not seeded yet, by the task that adds
 * each one:
 * - `role`, `roleAssignment`: A4-01: the fixture's roles grant permissions that no module declares
 *   before then, and the database refuses them
 * - `serviceIdentity`, `delegation`: A2-06
 * - `account`, `relationshipType`, `accountRelationship`, `contact`: A3-03 (the contract; the
 *   tables come with A3-04)
 * - `project`, `projectMember`, `task`, `checklist`, `checklistItem`: A4-01 (the contract; the
 *   tables come with A4-02)
 */
import { newId, TenantId } from '@aibos/contracts';
import type { Db, TenantTx } from '@aibos/db';
import { issueTenantContext, type AuthDb } from '@aibos/db/bootstrap';
import type {
  FixtureMembership,
  FixtureOrgNode,
  FixtureTenant,
  FixtureUser,
  OrgNodeType,
} from './model.ts';
import type { FixtureEntity, FixtureSink } from './seed.ts';

export const DB_SINK_ENTITIES = [
  'tenant',
  'user',
  'orgNode',
  'membership',
] as const satisfies readonly FixtureEntity[];

type SeededEntity = (typeof DB_SINK_ENTITIES)[number];

const LATER: Readonly<Record<Exclude<FixtureEntity, SeededEntity>, string>> = {
  role: 'A4-01',
  roleAssignment: 'A4-01',
  serviceIdentity: 'A2-06',
  delegation: 'A2-06',
  account: 'A3-03',
  relationshipType: 'A3-03',
  accountRelationship: 'A3-03',
  contact: 'A3-03',
  project: 'A4-01',
  projectMember: 'A4-01',
  task: 'A4-01',
  checklist: 'A4-01',
  checklistItem: 'A4-01',
};

export const SEED_REMEDY =
  'Seeding is all-or-reset, not resumable: run `pnpm db:reset`, then `pnpm db:up`, ' +
  '`pnpm db:migrate` and `pnpm db:seed`.';

/** The keys that say a tenant or a person of the fixture is there already. */
const IDENTITY_CONSTRAINTS: readonly string[] = [
  'tenant_pkey',
  'tenant_slug_key',
  'app_user_pkey',
  'app_user_email_key',
];

/** A write of the seeding failed: the database may be partly seeded. */
export class SeedFailedError extends Error {
  override readonly name = 'SeedFailedError';
}

/** Of a database that lacks a migration: an unknown table, column or schema. */
export const isNotMigrated = (error: unknown): boolean =>
  ['42P01', '42703', '3F000'].includes(String((error as { code?: unknown }).code));

/** The database is seeded, partly seeded or in use. */
export class SeedRefusedError extends Error {
  override readonly name = 'SeedRefusedError';
}

// Types, not interfaces: Kysely wants an index signature.
type Tables = {
  'app.tenant': {
    id: string;
    slug: string;
    name: string;
    locale: string;
    base_currency: string;
    status: string;
  };
  'app.app_user': { id: string; email: string; display_name: string; status: string };
  'app.org_node': {
    tenant_id: string;
    id: string;
    type: OrgNodeType;
    name: string;
    parent_id: string | null;
    parent_type: OrgNodeType | null;
    tax_number: string | null;
  };
  'app.membership': {
    tenant_id: string;
    id: string;
    user_id: string;
    type: string;
    status: string;
    home_node_id: string;
  };
};

const isSeeded = (entity: FixtureEntity): entity is SeededEntity =>
  (DB_SINK_ENTITIES as readonly string[]).includes(entity);

export function createDbSink({ db, authDb }: { db: Db; authDb: AuthDb }): FixtureSink {
  const inTenant = (tenantId: string, work: (tx: TenantTx) => Promise<unknown>) => {
    const context = issueTenantContext(db, {
      tenantId: TenantId.parse(tenantId),
      actor: { type: 'system', name: 'fixture-seeding' },
      requestId: newId(),
    });
    return db.withTenantTx(context, work);
  };

  // `seedFixture` gives each entity rows of its own type.
  const writers: Record<
    SeededEntity,
    (tenantId: string, rows: readonly object[]) => Promise<unknown>
  > = {
    user: (_, rows) =>
      authDb.withAuthTx((tx) =>
        tx
          .$extendTables<Tables>()
          .insertInto('app.app_user')
          .values(
            (rows as readonly FixtureUser[]).map(({ id, email, displayName, status }) => ({
              id,
              email,
              display_name: displayName,
              status,
            })),
          )
          .execute(),
      ),
    tenant: (tenantId, rows) =>
      inTenant(tenantId, (tx) =>
        tx
          .$extendTables<Tables>()
          .insertInto('app.tenant')
          .values(
            (rows as readonly FixtureTenant[]).map((t) => ({
              id: t.id,
              slug: t.slug,
              name: t.name,
              locale: t.locale,
              base_currency: t.baseCurrency,
              status: t.status,
            })),
          )
          .execute(),
      ),
    orgNode: (tenantId, rows) => {
      const nodes = rows as readonly FixtureOrgNode[];
      const typeOf = new Map(nodes.map(({ id, type }) => [id, type]));
      // One statement: the foreign key to the parent is checked at its end.
      return inTenant(tenantId, (tx) =>
        tx
          .$extendTables<Tables>()
          .insertInto('app.org_node')
          .values(
            nodes.map((node) => ({
              tenant_id: node.tenantId,
              id: node.id,
              type: node.type,
              name: node.name,
              parent_id: node.parentId,
              parent_type: node.parentId === null ? null : (typeOf.get(node.parentId) ?? null),
              tax_number: node.taxNumber,
            })),
          )
          .execute(),
      );
    },
    membership: (tenantId, rows) =>
      inTenant(tenantId, (tx) =>
        tx
          .$extendTables<Tables>()
          .insertInto('app.membership')
          .values(
            (rows as readonly FixtureMembership[]).map((m) => ({
              tenant_id: m.tenantId,
              id: m.id,
              user_id: m.userId,
              type: m.type,
              status: m.status,
              home_node_id: m.homeNodeId,
            })),
          )
          .execute(),
      ),
  };

  return {
    async insert(entity, tenantId, rows) {
      if (!isSeeded(entity)) {
        throw new Error(`The database sink cannot seed '${entity}' yet: ${LATER[entity]} adds it`);
      }
      if (rows.length === 0) return;
      try {
        // Persons alone belong to no tenant, and `seedFixture` passes null for them.
        await writers[entity](tenantId ?? '', rows);
      } catch (error) {
        const { code, constraint, message } = error as {
          code?: string;
          constraint?: string;
          message?: string;
        };
        if (code === '23505' && IDENTITY_CONSTRAINTS.includes(constraint ?? '')) {
          throw new SeedRefusedError(
            `Already seeded: a ${entity} of the fixture is there already. ${SEED_REMEDY}`,
            { cause: error },
          );
        }
        if (isNotMigrated(error)) throw error;
        // The driver's message of a broken constraint can go on to quote values: its name will do.
        const why = constraint ? `it breaks the constraint ${constraint}` : (message ?? 'unknown');
        throw new SeedFailedError(`Seeding a ${entity} failed: ${why}`, { cause: error });
      }
    },
  };
}
