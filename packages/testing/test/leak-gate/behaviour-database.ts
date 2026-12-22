/** One migrated template and copies of it, with the executors the behaviour suite needs. */
import { findMigrationRoots } from '@aibos/db/migrate';
import { createScratchDatabase, repositoryRoot, type ScratchDb } from '@aibos/db/test-support';
import { statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ALLOWLIST } from '../../src/leak-gate/allowlist.ts';
import {
  runIndirectAccess,
  runPolicyBehaviour,
  runRoleBehaviour,
  tableName,
  type BehaviourOptions,
  type RunWith,
  type Tenants,
} from '../../src/leak-gate/behaviour.ts';
import { auditCatalog } from '../../src/leak-gate/catalog.ts';
import { rowFactories } from '../../src/leak-gate/rows.ts';
import { sampleRoot, type Client } from './database.ts';
import './row-factories.ts';

/**
 * `LEAK_GATE_EXTRA_MIGRATIONS` names one directory of packages/testing/fixtures whose migrations
 * are applied after all others, for the test that a leak fails the command. It can only add: every
 * other migration and every check stays, and a value that names no such directory is an error.
 */
export function extraRoots(name = process.env['LEAK_GATE_EXTRA_MIGRATIONS']): string[] {
  if (name === undefined) return [];
  const fixtures = resolve(import.meta.dirname, '../../fixtures');
  const root = resolve(fixtures, name);
  if (dirname(root) !== fixtures || !statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(
      'LEAK_GATE_EXTRA_MIGRATIONS must name a directory of packages/testing/fixtures',
    );
  }
  return [root];
}

/** Every real migration and the sample tables. Nothing stays connected to it. */
export const createTemplate = async (extra: string[] = []): Promise<ScratchDb> =>
  createScratchDatabase({
    migrationRoots: [...(await findMigrationRoots(repositoryRoot)), sampleRoot, ...extra],
  });

/** One transaction on `client`. `sessionLevel` is the mistake the pooler suite must notice. */
export const transactions =
  (client: Client, { sessionLevel = false } = {}): RunWith =>
  async (setting, work) => {
    await client.query('BEGIN');
    try {
      if (setting !== null) {
        const local = String(!sessionLevel);
        await client.query(`SELECT set_config('app.tenant_id', $1, ${local})`, [setting]);
      }
      const result = await work(client);
      // COMMIT of a failed transaction succeeds as a rollback.
      const { command } = await client.query('COMMIT');
      if (command !== 'COMMIT') throw new Error('the transaction was rolled back');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  };

/** A copy of the template. */
export async function openCopy(template: ScratchDb) {
  const scratch = await createScratchDatabase({ template });
  const clients: Client[] = [];
  const connect = async (...target: Parameters<ScratchDb['connect']>): Promise<Client> => {
    const client = await scratch.connect(...target);
    clients.push(client);
    return client;
  };
  const dispose = async () => {
    await Promise.all(clients.map((client) => client.end()));
    await scratch.drop();
  };
  try {
    const owner = await connect('app_owner');
    const superuser = await connect('superuser');
    const runtime = await connect('app_runtime', 'pooler');
    const auth = await connect('app_auth', 'pooler');
    const roleClients = {
      app_runtime: await connect('app_runtime'),
      app_auth: await connect('app_auth'),
    };
    const audit = (minTenantTables = 0) =>
      auditCatalog(owner, ALLOWLIST, { roleClients, minTenantTables });

    const tenants: Tenants = [randomUUID(), randomUUID()];
    /** The executors of the runtime part, on `client`, which is logged in as `role`. */
    const executors = (client: Client, role: 'app_runtime' | 'superuser') => {
      const run = transactions(client);
      const runWith: RunWith = async (setting, work) => {
        if (setting !== null) return run(setting, work);
        // Only a new session has never used the setting.
        const fresh = await scratch.connect(role);
        try {
          return await transactions(fresh)(null, work);
        } finally {
          await fresh.end();
        }
      };
      return { runAs: run, runWith };
    };
    /** Every tenant table of the catalog, or the one named, with every other row factory ignored. */
    const options = async (only?: string): Promise<BehaviourOptions> => {
      const { tenantTables } = await audit();
      const wanted = (name: string) => only === undefined || name === only;
      return {
        ...executors(runtime, 'app_runtime'),
        tables: tenantTables.filter((table) => wanted(tableName(table))),
        factories: new Map([...rowFactories].filter(([name]) => wanted(name))),
        tenants,
      };
    };
    /** The whole behaviour suite, by part. */
    const behaviour = async (only?: string) => {
      const base = await options(only);
      const roles = [
        { ...base, role: 'app_owner', runRole: transactions(owner) },
        { ...base, role: 'app_auth', runRole: transactions(auth) },
      ] as const;
      return {
        runtime: await runPolicyBehaviour(base),
        owner: await runRoleBehaviour(roles[0]),
        auth: await runRoleBehaviour(roles[1]),
        indirect: await runIndirectAccess(base),
      };
    };
    return {
      ...{ owner, superuser, runtime, auth, connect, tenants, dispose },
      ...{ audit, executors, options, behaviour },
    };
  } catch (error) {
    await dispose().catch(() => undefined);
    throw error;
  }
}

export type Copy = Awaited<ReturnType<typeof openCopy>>;
