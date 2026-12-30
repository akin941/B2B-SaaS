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
  quote,
  tableSql,
  type BehaviourOptions,
  type BehaviourResult,
  type Probe,
  type RunWith,
  type Tenants,
} from '../../src/leak-gate/bench.ts';
import { runPolicyBehaviour, runRoleBehaviour } from '../../src/leak-gate/behaviour.ts';
import { runIndirectAccess, type IndirectResult } from '../../src/leak-gate/indirect.ts';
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

export const PARTS = ['runtime', 'owner', 'auth', 'indirect', 'global', 'preLogin'] as const;
export type Part = (typeof PARTS)[number];

/** For a run of the suite over one table, of a copy whose schema does not change meanwhile. */
export interface Run {
  /** The parts to run: a table of one kind has nothing to do in the parts of the others. */
  parts?: readonly Part[];
  /** An audit of the copy, so that it is not read again for every part of every table. */
  catalogue?: Awaited<ReturnType<typeof auditCatalog>>;
  populated?: boolean;
  onProbe?: (part: Part, probe: Probe) => void;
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
    /** What `run` says to the options of a part. */
    const reporting = (part: Part, { populated, onProbe }: Run) => ({
      ...(populated !== undefined && { populated }),
      ...(onProbe && {
        onProbe: (probe: Probe) => {
          onProbe(part, probe);
        },
      }),
    });
    /** With `db`, the statements of a tenant run through its `withTenantTx`. */
    const options = async (
      only?: string,
      factories: RowFactories = rowFactories,
      db?: Db,
      known?: Run['catalogue'],
    ): Promise<BehaviourOptions> => ({
      factories,
      ...asRuntime,
      ...(db && { runAs: throughWithTenantTx(db) }),
      // Past every privilege and policy: what is judged is what others can do with the rows.
      runOperator: transactions(superuser),
      auth,
      enforceForeignKeys: async (on) => {
        await superuser.query(foreignKeyTriggers(on ? 'ENABLE' : 'DISABLE'));
      },
      tables: (known ?? (await audit())).tenantTables,
      tenants,
      ...(only !== undefined && { only }),
    });
    const indirect = async (
      only?: string,
      globalResults?: readonly GlobalResult[],
      factories?: RowFactories,
      db?: Db,
      run: Run = {},
    ) =>
      runIndirectAccess({
        ...(await options(only, factories, db, run.catalogue)),
        ...reporting('indirect', run),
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
    const shared = async (
      only?: string,
      db?: Db,
      authDb?: AuthDb,
      known?: Run['catalogue'],
    ): Promise<SharedOptions> => {
      const catalogue = known ?? (await audit());
      const { tenantTables: tables, globalTables: globals, personTables: persons } = catalogue;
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
    /** The behaviour suite, by part: all of it, or what `run` names. */
    const behaviour = async (
      only?: string,
      factories?: RowFactories,
      db?: Db,
      authDb?: AuthDb,
      run: Run = {},
    ) => {
      const { parts = PARTS, catalogue } = run;
      const base = await options(only, factories, db, catalogue);
      const roles = [
        { ...base, role: 'app_owner', runRole: transactions(owner) },
        { ...base, role: 'app_auth', runRole: transactions(auth) },
      ] as const;
      const ofShared = async (part: Part) => ({
        ...(await shared(only, db, authDb, catalogue)),
        ...reporting(part, run),
      });
      const runners: Record<Exclude<Part, 'indirect'>, () => Promise<BehaviourResult>> = {
        runtime: () => runPolicyBehaviour({ ...base, ...reporting('runtime', run) }),
        owner: () => runRoleBehaviour({ ...roles[0], ...reporting('owner', run) }),
        auth: () => runRoleBehaviour({ ...roles[1], ...reporting('auth', run) }),
        global: async () => runGlobalBehaviour(await ofShared('global')),
        preLogin: async () => runPreLoginBehaviour(await ofShared('preLogin')),
      };
      // In this order whatever is named: what a part leaves behind is what the next one meets.
      const result = {} as Record<Part, BehaviourResult> & { indirect: IndirectResult };
      for (const part of PARTS) {
        if (!parts.includes(part)) continue;
        if (part === 'indirect')
          result.indirect = await indirect(only, undefined, factories, db, run);
        else result[part] = await runners[part]();
      }
      return result;
    };
    /** The tenant tables in which not both tenants have a row, of those that have a factory. */
    const emptyTables = async (catalogue: NonNullable<Run['catalogue']>): Promise<string[]> => {
      const tables = catalogue.tenantTables.filter((ref) =>
        rowFactories.has(`${ref.schema}.${ref.name}`),
      );
      const ids = tenants.map((id) => superuser.escapeLiteral(id));
      const query = tables.map((ref) => {
        const column = quote(ref.tenantColumn);
        const has = ids.map(
          (id) => `EXISTS (SELECT FROM ${tableSql(ref)} WHERE ${column} = ${id})`,
        );
        const name = superuser.escapeLiteral(`${ref.schema}.${ref.name}`);
        return `SELECT ${name} AS name WHERE NOT (${has.join(' AND ')})`;
      });
      const { rows } = await superuser.query<{ name: string }>(query.join(' UNION ALL '));
      return rows.map((row) => row.name);
    };
    const problems = await populate(await options());
    if (problems.size > 0) throw new Error(`cannot populate: ${JSON.stringify([...problems])}`);
    return {
      ...{ owner, superuser, runtime, auth, connect, tenants, dispose },
      ...{ audit, application, preLogin, executors, options, shared, behaviour, indirect },
      emptyTables,
    };
  } catch (error) {
    await dispose().catch(() => undefined);
    throw error;
  }
}

export type Copy = Awaited<ReturnType<typeof openCopy>>;

/** The first two are the path the product uses, the last one the database alone. */
export const PATHS = [
  'through withTenantTx and the pooler',
  'through withTenantTx, without a pooler',
  'by the database alone',
] as const;

/**
 * What the tests of one path share: its connections, and the one order in which the gate judges,
 * a table at a time (behaviour.db.test.ts). The self-test of that order runs through here as well.
 */
export async function openPath(
  copy: Copy,
  path: (typeof PATHS)[number],
  catalogue: NonNullable<Run['catalogue']>,
) {
  let db: Db | undefined;
  let authDb: AuthDb | undefined;
  if (path.startsWith('through')) {
    const via = path.endsWith('the pooler') ? 'pooler' : 'direct';
    db = await copy.application({ via });
    // The pre-login role by its own path as well.
    authDb = await copy.preLogin({ via });
  }
  // Every table once, on the connections of the path, before the first is judged: a write to a
  // later table can leave state in a session that opens an earlier one.
  const problems = await populate(await copy.options(undefined, undefined, db, catalogue));
  if (problems.size > 0) throw new Error(`cannot populate: ${JSON.stringify([...problems])}`);

  const judge = async (name: string, parts: readonly Part[], onProbe?: Run['onProbe']) => {
    // Rows in every table, because a policy can depend on those of another. Making them again for
    // every table would cost more with every table, so only where some are missing.
    const populated = (await copy.emptyTables(catalogue)).length === 0;
    const run: Run = { parts, catalogue, populated, ...(onProbe && { onProbe }) };
    return copy.behaviour(name, undefined, db, authDb, run);
  };
  return { db, authDb, judge };
}
