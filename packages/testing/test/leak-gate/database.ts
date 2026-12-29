/** A migrated scratch database with the connections the audit and the red cases need. */
import { createScratchDatabase, localConnection, type ScratchDb } from '@aibos/db/test-support';
import { migrateToLatest } from '@aibos/db/migrate';
import { resolve } from 'node:path';
import { ALLOWLIST, type AllowlistItem } from '../../src/leak-gate/allowlist.ts';
import { auditCatalog } from '../../src/leak-gate/catalog.ts';

export const sampleRoot = resolve(import.meta.dirname, '../../fixtures/migrations');
/** Rows of the catalogue tables; only beside every real migration. */
export const moduleRows = resolve(import.meta.dirname, '../../fixtures/module-rows');

export type Client = Awaited<ReturnType<ScratchDb['connect']>>;

export async function migratedDatabase(roots: string[]) {
  const scratch = await createScratchDatabase();
  const clients: Client[] = [];
  const connect = async (role: Parameters<ScratchDb['connect']>[0]) => {
    const client = await scratch.connect(role);
    clients.push(client);
    return client;
  };
  const dispose = async () => {
    await Promise.all(clients.map((client) => client.end()));
    await scratch.drop();
  };
  try {
    // Also with no migration at all, so that the journal is there, as after `pnpm db:migrate`.
    const connection = localConnection({ role: 'app_owner', database: scratch.name });
    await migrateToLatest({ connection, roots, log: () => undefined });
    const owner = await connect('app_owner');
    const superuser = await connect('superuser');
    const roleClients = {
      app_runtime: await connect('app_runtime'),
      app_auth: await connect('app_auth'),
      app_queue: await connect('app_queue'),
    };
    const audit = (allowlist: readonly AllowlistItem[] = ALLOWLIST, minTenantTables = 0) =>
      auditCatalog(owner, allowlist, { roleClients, minTenantTables });
    return { name: scratch.name, owner, superuser, roleClients, audit, dispose };
  } catch (error) {
    await dispose().catch(() => undefined);
    throw error;
  }
}

export type Database = Awaited<ReturnType<typeof migratedDatabase>>;
