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

/** SQLSTATE of `CREATE DATABASE … TEMPLATE` when the template does not exist. */
const UNDEFINED_DATABASE = '3D000';

/** Every step, also after one has failed; the first failure is the one reported. */
async function all(...steps: (() => Promise<void>)[]): Promise<void> {
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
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
    } catch (error) {
      // The sweep of scratch databases drops one that is over an hour old and unused, as a
      // template is: seed it again. Every other failure is the caller's to see.
      if ((error as { code?: unknown }).code !== UNDEFINED_DATABASE) throw error;
      template = await seededTemplate(fixture, documents);
      return createScratchDatabase({ template });
    }
  };

  /** A fresh copy and the Db on it, or neither. */
  const openCopy = async (): Promise<{ current: ScratchDb; db: Db }> => {
    const current = await copy();
    try {
      return { current, db: await openDb(current.name, 'pooler') };
    } catch (error) {
      await current.drop().catch(() => undefined);
      throw error;
    }
  };

  let current: ScratchDb;
  let db: Db;
  try {
    ({ current, db } = await openCopy());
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
      // The new one first: if it cannot be made, the world stays as it is.
      const next = await openCopy();
      const used = { current, db };
      ({ current, db } = next);
      await all(
        () => used.db.close(),
        () => used.current.drop(),
      );
    },
    async close() {
      await all(
        () => db.close(),
        () => current.drop(),
        () => template.drop(),
      );
    },
  };
  databases.set(world, () => ({ template, current }));
  return world;
}
