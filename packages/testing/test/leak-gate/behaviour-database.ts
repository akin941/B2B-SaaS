/** One migrated template and copies of it, with the executors the behaviour suite needs. */
import type { Db } from '@aibos/db';
import type { AuthDb } from '@aibos/db/bootstrap';
import { findMigrationRoots } from '@aibos/db/migrate';
import { createScratchDatabase, repositoryRoot, type ScratchDb } from '@aibos/db/test-support';
import { statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ALLOWLIST, type GlobalResult } from '../../src/leak-gate/allowlist.ts';
import {
  populate,
  type BehaviourOptions,
  type RunWith,
  type Tenants,
} from '../../src/leak-gate/bench.ts';
import { runPolicyBehaviour, runRoleBehaviour } from '../../src/leak-gate/behaviour.ts';
import { runIndirectAccess } from '../../src/leak-gate/indirect.ts';
import { auditCatalog } from '../../src/leak-gate/catalog.ts';
import {
  runGlobalBehaviour,
  runPreLoginBehaviour,
  type SharedOptions,
} from '../../src/leak-gate/shared.ts';
import { rowFactories, type RowFactories } from '../../src/leak-gate/rows.ts';
import {
  applicationOr,
  openAuthDb,
  openDb,
  throughWithTenantTx,
  throughWithUserTx,
} from './application.ts';
import { moduleRows, sampleRoot, type Client } from './database.ts';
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

/** Every real migration, the sample tables and rows of the catalogue. Nothing stays connected. */
export const createTemplate = async (extra: string[] = []): Promise<ScratchDb> =>
  createScratchDatabase({
    migrationRoots: [
      ...(await findMigrationRoots(repositoryRoot)),
      ...[sampleRoot, moduleRows],
      ...extra,
    ],
  });

/**
 * One transaction on `client` with any setting: the raw executor. Nothing outside packages/testing
 * may use it (boundary rule `leak-gate-restricted`). `sessionLevel` is the mistake the pooler suite must
 * notice. `name` is the setting that says whom the transaction is for.
 */
export const transactions =
  (client: Client, { sessionLevel = false, name = 'app.tenant_id' } = {}): RunWith =>
  async (setting, work) => {
    const value = client.escapeLiteral(setting ?? '');
    // No application role can call set_config; the utility statement is open to every connection.
    const set = `SET ${sessionLevel ? 'SESSION' : 'LOCAL'}`;
    // The opener never names a tenant without an actor, and a column may default to it.
    const actor = name === 'app.tenant_id' ? `; ${set} app.actor_id = 'system:leak-gate'` : '';
    const context = `${set} ${name} = ${value}${actor}`;
    // In one message, because the suite runs thousands of these.
    await client.query(setting === null ? 'BEGIN' : `BEGIN; ${context}`);
    try {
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

/**
 * Turns the internal triggers of foreign keys on or off; those of the application stay on. While
 * they are off, a statement without a condition does not fail on the tenant's own references
 * before it shows what it reaches.
 */
const foreignKeyTriggers = (command: 'ENABLE' | 'DISABLE') => `
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT g.tgrelid::regclass AS relation, g.tgname
           FROM pg_trigger g JOIN pg_constraint c ON c.oid = g.tgconstraint
           WHERE g.tgisinternal AND c.contype = 'f'
             AND g.tgenabled = '${command === 'ENABLE' ? 'D' : 'O'}'
  LOOP
    EXECUTE format('ALTER TABLE %s ${command} TRIGGER %I', t.relation, t.tgname);
  END LOOP;
END $$`;

/** A copy of the template, with rows of both tenants in every table. */
export async function openCopy(template: ScratchDb) {
  const scratch = await createScratchDatabase({ template });
  const clients: Client[] = [];
  const dbs: (Db | AuthDb)[] = [];
  const connect = async (...target: Parameters<ScratchDb['connect']>): Promise<Client> => {
    const client = await scratch.connect(...target);
    clients.push(client);
    return client;
  };
  const dispose = async () => {
    await Promise.all([...dbs.map((db) => db.close()), ...clients.map((client) => client.end())]);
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
      app_queue: await connect('app_queue'),
    };
    const audit = (minTenantTables = 0) =>
      auditCatalog(owner, ALLOWLIST, { roleClients, minTenantTables });

    // One id below the other, for policies that compare.
    const tenants: Tenants = [`0${randomUUID().slice(1)}`, `f${randomUUID().slice(1)}`];
    /** The executors of the runtime part, on `client`, which is logged in as `role`. */
    const executors = (
      client: Client,
      role: 'app_runtime' | 'app_auth' | 'superuser',
      name = 'app.tenant_id',
    ) => {
      const run = transactions(client, { name });
      let untouched: Promise<Client> | undefined;
      const runWith: RunWith = async (setting, work) => {
        if (setting !== null) return run(setting, work);
        // A session of its own, on which nothing ever uses the setting.
        untouched ??= connect(role);
        return transactions(await untouched, { name })(null, work);
      };
      const runUnset: BehaviourOptions['runUnset'] = (work) => run(null, work);
      return { runAs: run, runWith, runUnset };
    };
    /** Every tenant table of the catalog; `only` one of them is judged. */
    const asRuntime = executors(runtime, 'app_runtime');
    const asAuth = executors(auth, 'app_auth');
    const asPerson = executors(auth, 'app_auth', 'app.user_id');
    /** A `Db` of the application on this copy. */
    const application = async (target: Parameters<typeof openDb>[1]): Promise<Db> => {
      const db = await openDb(scratch.name, target);
      dbs.push(db);
      return db;
    };
    const preLogin = async (target: Parameters<typeof openAuthDb>[1]): Promise<AuthDb> => {
      const db = await openAuthDb(scratch.name, target);
      dbs.push(db);
      return db;
    };
    /** With `db`, the statements of a tenant run through its `withTenantTx`. */
    const options = async (
      only?: string,
      factories: RowFactories = rowFactories,
      db?: Db,
    ): Promise<BehaviourOptions> => ({
      factories,
      ...asRuntime,
      ...(db && { runAs: throughWithTenantTx(db) }),
      auth,
      enforceForeignKeys: async (on) => {
        await superuser.query(foreignKeyTriggers(on ? 'ENABLE' : 'DISABLE'));
      },
      tables: (await audit()).tenantTables,
      tenants,
      ...(only !== undefined && { only }),
    });
    const indirect = async (
      only?: string,
      globalResults?: readonly GlobalResult[],
      factories?: RowFactories,
      db?: Db,
    ) =>
      runIndirectAccess({
        ...(await options(only, factories, db)),
        roles: [
          {
            role: 'app_runtime',
            runWith: db ? applicationOr(db, asRuntime.runWith) : asRuntime.runWith,
          },
          { role: 'app_auth', runWith: asAuth.runWith },
        ],
        ...(globalResults !== undefined && { globalResults }),
      });
    /** With `db` and `authDb`, valid tenants and people go through them. */
    const shared = async (only?: string, db?: Db, authDb?: AuthDb): Promise<SharedOptions> => {
      const { tenantTables: tables, globalTables: globals, personTables: persons } = await audit();
      const runtimeAs = db ? throughWithTenantTx(db) : asRuntime.runAs;
      return {
        ...{ tables, globals, persons },
        hands: { as: asRuntime.runAs, auth },
        runtime: { ...asRuntime, runAs: runtimeAs },
        person: { ...asPerson, runAs: authDb ? throughWithUserTx(authDb) : asPerson.runAs },
        authWithTenant: asAuth.runWith,
        owner: transactions(owner),
        ...(only !== undefined && { only }),
      };
    };
    /** The whole behaviour suite, by part. */
    const behaviour = async (only?: string, factories?: RowFactories, db?: Db, authDb?: AuthDb) => {
      const base = await options(only, factories, db);
      const roles = [
        { ...base, role: 'app_owner', runRole: transactions(owner) },
        { ...base, role: 'app_auth', runRole: transactions(auth) },
      ] as const;
      return {
        runtime: await runPolicyBehaviour(base),
        owner: await runRoleBehaviour(roles[0]),
        auth: await runRoleBehaviour(roles[1]),
        indirect: await indirect(only, undefined, factories, db),
        global: await runGlobalBehaviour(await shared(only, db, authDb)),
        preLogin: await runPreLoginBehaviour(await shared(only, db, authDb)),
      };
    };
    const problems = await populate(await options());
    if (problems.size > 0) throw new Error(`cannot populate: ${JSON.stringify([...problems])}`);
    return {
      ...{ owner, superuser, runtime, auth, connect, tenants, dispose },
      ...{ audit, application, preLogin, executors, options, shared, behaviour, indirect },
    };
  } catch (error) {
    await dispose().catch(() => undefined);
    throw error;
  }
}

export type Copy = Awaited<ReturnType<typeof openCopy>>;
