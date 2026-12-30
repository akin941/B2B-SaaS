/**
 * The catalogue synchronised into a database, and the means to make tenants, people, nodes and
 * members in it, for the tests of roles. The test file makes the database and hands it over: a
 * helper of the server makes none (.dependency-cruiser.cjs, `db-test-support-restricted`).
 */
import type { Preset } from '@aibos/authz';
import { Secret } from '@aibos/config';
import { newId, TenantId, type TenantContext } from '@aibos/contracts';
import type { Db, TenantTx } from '@aibos/db';
import { createAuthDb, createDb, issueTenantContext, type AuthDb } from '@aibos/db/bootstrap';
import { writeCatalogue } from '../../src/sync-catalogue.ts';

/** As much of a `pg` client as the helper asks for. */
interface Client {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
  end(): Promise<void>;
}

/** A scratch database with the migrations applied, and how to reach it as a role. */
export interface MigratedDatabase<S extends Scratch = Scratch> {
  readonly scratch: S;
  readonly connection: (target: {
    role: 'app_owner' | 'app_runtime' | 'app_auth';
    database: string;
    via?: 'pooler';
  }) => object;
}
interface Scratch {
  readonly name: string;
  connect(role: 'superuser' | 'app_runtime'): Promise<Client>;
  drop(): Promise<void>;
}

export interface RolesWorld<S extends Scratch = Scratch> {
  readonly scratch: S;
  readonly superuser: Awaited<ReturnType<S['connect']>>;
  readonly db: Db;
  readonly auth: AuthDb;
  /** Runs the synchronisation of a deploy; its lines. */
  sync(presets?: readonly Preset[]): Promise<string[]>;
  inTenant<T>(tenantId: string, work: (tx: TenantTx, ctx: TenantContext) => Promise<T>): Promise<T>;
  /** A tenant with a legal entity (`root`), a branch under it and a department under that. */
  tenant(): Promise<Tenant>;
  /** A person with a membership of the tenant; the id of the membership. */
  member(
    tenantId: string,
    options?: { type?: 'internal' | 'external'; status?: 'active' | 'inactive' },
  ): Promise<{ id: string; userId: string }>;
  rows<R extends object>(text: string, values?: unknown[]): Promise<R[]>;
  close(): Promise<void>;
}

export interface Tenant {
  readonly id: string;
  readonly root: string;
  readonly branch: string;
  readonly department: string;
}

export async function createRolesWorld<S extends Scratch>({
  scratch,
  connection,
}: MigratedDatabase<S>): Promise<RolesWorld<S>> {
  const superuser = (await scratch.connect('superuser')) as Awaited<ReturnType<S['connect']>>;
  const sync = async (presets?: readonly Preset[]) => {
    const lines: string[] = [];
    const owner = connection({ role: 'app_owner', database: scratch.name }) as Parameters<
      typeof writeCatalogue
    >[0];
    await writeCatalogue(owner, (line) => lines.push(line), undefined, {}, presets);
    return lines;
  };
  await sync();
  const gate = (role: 'app_runtime' | 'app_auth') => {
    const target = { role, via: 'pooler', database: scratch.name } as const;
    const reach = connection(target) as { host: string; port: number; user: string };
    const { host, port, user } = reach;
    const { password } = reach as { password?: unknown };
    const secret = new Secret(password as string);
    return { host, port, user, database: scratch.name, password: secret, poolSize: 8 };
  };
  const db = await createDb(gate('app_runtime'));
  const auth = await createAuthDb(gate('app_auth'));
  const rows = async <R extends object>(text: string, values: unknown[] = []): Promise<R[]> =>
    (await superuser.query(text, values)).rows as R[];

  return {
    ...{ scratch, superuser, db, auth, sync, rows },
    inTenant: (tenantId, work) => {
      const ctx = issueTenantContext(db, {
        tenantId: TenantId.parse(tenantId),
        actor: { type: 'system', name: 'roles-test' },
        requestId: newId(),
      });
      return db.withTenantTx(ctx, (tx) => work(tx, ctx));
    },
    tenant: async () => {
      const [id, root, branch, department] = [newId(), newId(), newId(), newId()];
      await superuser.query(
        `INSERT INTO app.tenant (id, slug, name, locale, base_currency)
         VALUES ($1::uuid, $1::text, 'Synthetic', 'en', 'EUR')`,
        [id],
      );
      await superuser.query(
        `INSERT INTO app.org_node (tenant_id, id, type, name, parent_id, parent_type) VALUES
           ($1, $2, 'legal_entity', 'root', NULL, NULL),
           ($1, $3, 'branch', 'branch', $2, 'legal_entity'),
           ($1, $4, 'department', 'department', $3, 'branch')`,
        [id, root, branch, department],
      );
      return { id, root, branch, department };
    },
    member: async (tenantId, { type = 'internal', status = 'active' } = {}) => {
      const [id, userId] = [newId(), newId()];
      await superuser.query(
        `INSERT INTO app.app_user (id, email, display_name) VALUES ($1, $2, 'Synthetic Person')`,
        [userId, `${userId}@example.test`],
      );
      await superuser.query(
        `INSERT INTO app.membership (tenant_id, id, user_id, type, status)
         VALUES ($1, $2, $3, $4, $5)`,
        [tenantId, id, userId, type, status],
      );
      return { id, userId };
    },
    close: async () => {
      await Promise.all([db.close(), auth.close(), superuser.end()]);
      await scratch.drop();
    },
  };
}
