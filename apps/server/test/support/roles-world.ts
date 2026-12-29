/**
 * A migrated database with the catalogue synchronised, and the means to make tenants, people, nodes
 * and members in it, for the tests of roles. Test-only.
 */
import type { Preset } from '@aibos/authz';
import { Secret } from '@aibos/config';
import { newId, TenantId, type TenantContext } from '@aibos/contracts';
import type { Db, TenantTx } from '@aibos/db';
import { createAuthDb, createDb, issueTenantContext, type AuthDb } from '@aibos/db/bootstrap';
import { findMigrationRoots } from '@aibos/db/migrate';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import { writeCatalogue } from '../../src/sync-catalogue.ts';

export type Client = Awaited<ReturnType<ScratchDb['connect']>>;

export interface RolesWorld {
  readonly scratch: ScratchDb;
  readonly superuser: Client;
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

export async function createRolesWorld(roots?: string[]): Promise<RolesWorld> {
  const scratch = await createScratchDatabase({
    migrationRoots: roots ?? (await findMigrationRoots(repositoryRoot)),
  });
  const superuser = await scratch.connect('superuser');
  const sync = async (presets?: readonly Preset[]) => {
    const lines: string[] = [];
    const owner = localConnection({ role: 'app_owner', database: scratch.name });
    await writeCatalogue(owner, (line) => lines.push(line), undefined, {}, presets);
    return lines;
  };
  await sync();
  const gate = (role: 'app_runtime' | 'app_auth') => {
    const target = { role, via: 'pooler', database: scratch.name } as const;
    const { host = '', port = 0, user = '', password } = localConnection(target);
    const secret = new Secret(password as string);
    return { host, port, user, database: scratch.name, password: secret, poolSize: 8 };
  };
  const db = await createDb(gate('app_runtime'));
  const auth = await createAuthDb(gate('app_auth'));
  const rows = async <R extends object>(text: string, values: unknown[] = []) =>
    (await superuser.query<R>(text, values)).rows;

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
