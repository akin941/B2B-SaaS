// The PoC world: a scratch database with the PoC schema and the seeded fixture. A seeded
// template is kept, and every reset is a fresh copy of it.
import { Secret } from '@aibos/config';
import { newId } from '@aibos/contracts';
import type { Db } from '@aibos/db';
import { createDb, issueTenantContext } from '@aibos/db/bootstrap';
import { createScratchDatabase, localConnection, type ScratchDb } from '@aibos/db/test-support';
import {
  buildDocumentSet,
  buildTwoTenantFixture,
  type DocumentSet,
  type TwoTenantFixture,
  type WorldState,
} from '@aibos/testing';
import { resolve } from 'node:path';
import { seedPocWorld } from './seed.js';
import { readSnapshot } from './state.js';

export const POC_MIGRATIONS = resolve(import.meta.dirname, '../migrations');

export interface PocWorld extends WorldState {
  readonly fixture: TwoTenantFixture;
  readonly documents: DocumentSet;
  /**
   * The application's way to the data, as `app_runtime` through the pooler. `reset()` replaces
   * it: read it anew, and issue contexts for it again.
   */
  readonly db: Db;
  /** Back to the seeded state. No transaction may be open. */
  reset(): Promise<void>;
  close(): Promise<void>;
}

/** For the tests of this package: what a scenario never gets. */
export interface PocDatabases {
  readonly template: ScratchDb;
  readonly current: ScratchDb;
}

const databases = new WeakMap<PocWorld, () => PocDatabases>();

export function databasesOf(world: PocWorld): PocDatabases {
  const found = databases.get(world);
  if (found === undefined) throw new Error('Not a world of createPocWorld');
  return found();
}

function openDb(database: string, via: 'direct' | 'pooler'): Promise<Db> {
  const { host, port, user, password } = localConnection({ role: 'app_runtime', via, database });
  if (host === undefined || port === undefined || user === undefined) {
    throw new Error('The local connection settings are incomplete');
  }
  if (typeof password !== 'string') throw new Error('The local password is missing');
  return createDb({ host, port, database, user, password: new Secret(password) });
}

async function seededTemplate(
  fixture: TwoTenantFixture,
  documents: DocumentSet,
): Promise<ScratchDb> {
  const template = await createScratchDatabase({ migrationRoots: [POC_MIGRATIONS] });
  try {
    // Directly: a pooler would keep a connection to the template, which then cannot be copied.
    const db = await openDb(template.name, 'direct');
    try {
      await seedPocWorld(db, fixture, documents);
    } finally {
      await db.close();
    }
  } catch (error) {
    await template.drop().catch(() => undefined);
    throw error;
  }
  return template;
}

export async function createPocWorld(): Promise<PocWorld> {
  const fixture = buildTwoTenantFixture();
  const documents = buildDocumentSet(fixture);
  let template = await seededTemplate(fixture, documents);

  const copy = async (): Promise<ScratchDb> => {
    try {
      return await createScratchDatabase({ template });
    } catch {
      // The sweep of scratch databases drops one that is over an hour old and unused, as a
      // template is: seed it again. Any other cause fails a second time, below.
      await template.drop();
      template = await seededTemplate(fixture, documents);
      return createScratchDatabase({ template });
    }
  };

  let current: ScratchDb;
  let db: Db;
  try {
    current = await copy();
    db = await openDb(current.name, 'pooler');
  } catch (error) {
    await template.drop().catch(() => undefined);
    throw error;
  }

  const world: PocWorld = {
    fixture,
    documents,
    get db() {
      return db;
    },
    async snapshot(tenantKey) {
      const tenant = fixture.tenants.find((t) => t.key === tenantKey);
      if (tenant === undefined) throw new Error(`Unknown fixture tenant: ${tenantKey}`);
      const context = issueTenantContext(db, {
        tenantId: tenant.id,
        actor: { type: 'system', name: 'poc-probe' },
        requestId: newId(),
      });
      return db.withTenantTx(context, (tx) => readSnapshot(tx, tenantKey));
    },
    async reset() {
      await db.close();
      const used = current;
      current = await copy();
      db = await openDb(current.name, 'pooler');
      await used.drop();
    },
    async close() {
      await db.close();
      await current.drop();
      await template.drop();
    },
  };
  databases.set(world, () => ({ template, current }));
  return world;
}
