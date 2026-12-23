/** A scratch database with the sample tenant tables, and a `Db` on it. */
import { Secret } from '@aibos/config';
import { newId, UserId, type TenantContext } from '@aibos/contracts';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import {
  createAuthDb,
  createDb,
  issueTenantContext,
  type AuthDb,
  type AuthTx,
  type DbConfig,
  type TenantContextInput,
} from '../src/bootstrap/index.ts';
import type { Db, TenantTx } from '../src/index.ts';
import { findMigrationRoots } from '../src/migrate/index.ts';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '../src/test-support/index.ts';
import type { LocalTarget } from '../src/local-env.ts';
import { TENANT_OPENER, USER_OPENER } from '../src/role-assert.ts';

/** By path: packages/testing depends on this package. */
const samples = resolve(repositoryRoot, 'packages/testing/fixtures/migrations');

export const createSampleDatabase = (): Promise<ScratchDb> =>
  createScratchDatabase({ migrationRoots: [samples] });

/** Every real table of the application, and the sample ones. */
export const createRealDatabase = async (): Promise<ScratchDb> =>
  createScratchDatabase({
    migrationRoots: [...(await findMigrationRoots(repositoryRoot)), samples],
  });

export function configFor(
  database: string,
  { role = 'app_runtime', via = 'pooler' }: Partial<LocalTarget> = {},
): DbConfig {
  const { host = '', port = 0, user = '', password } = localConnection({ role, via, database });
  return { host, port, database, user, password: new Secret(password as string) };
}

export const openDb = (
  scratch: ScratchDb,
  { via, ...config }: Partial<DbConfig> & Pick<LocalTarget, 'via'> = {},
): Promise<Db> => createDb({ ...configFor(scratch.name, via && { via }), ...config });

export const openAuthDb = (
  scratch: ScratchDb,
  { via = 'pooler', ...config }: Partial<DbConfig> & Pick<LocalTarget, 'via'> = {},
): Promise<AuthDb> =>
  createAuthDb({ ...configFor(scratch.name, { role: 'app_auth', via }), ...config });

export const newUserId = (): UserId => UserId.parse(newId());

export const input = (tenantId: string = newId()): TenantContextInput => ({
  tenantId,
  actor: { type: 'human', userId: newId(), membershipId: newId() },
  requestId: newId(),
});

export const contextOf = (db: Db, tenantId?: string): TenantContext =>
  issueTenantContext(db, input(tenantId));

// A type, not an interface: Kysely wants an index signature.
type SampleTables = {
  'app.leak_sample': { tenant_id: string; id: string; code: string; note: string | null };
};

export const samplesOf = (tx: TenantTx) => tx.$extendTables<SampleTables>();

export async function insertSample(tx: TenantTx, tenantId: string, code: string = randomUUID()) {
  const row = { tenant_id: tenantId, id: randomUUID(), code, note: null };
  await samplesOf(tx).insertInto('app.leak_sample').values(row).execute();
  return row;
}

/** Without a condition: only row-level security limits it. */
export async function visibleTenants(tx: TenantTx): Promise<string[]> {
  const rows = await samplesOf(tx).selectFrom('app.leak_sample').select('tenant_id').execute();
  return rows.map((row) => row.tenant_id);
}

type Work = (tx: AuthTx & TenantTx) => Promise<unknown>;
const nothing: Work = () => Promise.resolve();

/** The two gates run on the same code: what holds for one is tested for both. */
export const TENANTS = {
  kind: 'Db',
  role: 'app_runtime' as const,
  opener: TENANT_OPENER,
  open: (config: DbConfig): Promise<Db | AuthDb> => createDb(config),
  inside: (db: Db | AuthDb, fn = nothing) =>
    (db as Db).withTenantTx(contextOf(db as Db), fn as (tx: TenantTx) => Promise<unknown>),
};
export const PEOPLE = {
  kind: 'AuthDb',
  role: 'app_auth' as const,
  opener: USER_OPENER,
  open: (config: DbConfig): Promise<Db | AuthDb> => createAuthDb(config),
  inside: (db: Db | AuthDb, fn = nothing) =>
    (db as AuthDb).withUserTx(newUserId(), fn as (tx: AuthTx) => Promise<unknown>),
};
