/** Two tenants, a queue for each consumer of the tests, and a worker on it. */
import { Secret } from '@aibos/config';
import { defineEvent, newId, type EventDefinition, type TenantContext } from '@aibos/contracts';
import type { Db, TenantTx } from '@aibos/db';
import {
  createDb,
  createQueueDatabase,
  issueTenantContext,
  type DbConfig,
  type QueueDatabase,
  type TenantContextInput,
} from '@aibos/db/bootstrap';
import { createScratchDatabase, localConnection, type ScratchDb } from '@aibos/db/test-support';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Consumer } from '../../src/index.ts';
import { startWorker, type EventWorker, type LogEntry } from '../../src/worker/index.ts';

export const Noted = defineEvent({
  type: 'sample.node.noted',
  version: 1,
  payload: z.strictObject({ nodeId: z.uuid(), count: z.int().optional() }),
});

export type Client = Awaited<ReturnType<ScratchDb['connect']>>;

export interface TestDatabase {
  readonly name: string;
  /** Makes queues, as a migration does. */
  readonly owner: Client;
  /** Sees and forges what no application role can. */
  readonly admin: Client;
  connect(role: 'app_runtime' | 'app_queue' | 'app_auth'): Promise<Client>;
  drop(): Promise<void>;
}

/** A copy of the seeded database that the run made (vitest.db.config.ts). */
export async function openDatabase(): Promise<TestDatabase> {
  const template = { name: process.env['AIBOS_SEEDED_TEMPLATE'] ?? '' };
  const scratch = await createScratchDatabase({ template });
  const owner = await scratch.connect('app_owner');
  const admin = await scratch.connect('superuser');
  return {
    ...{ name: scratch.name, owner, admin },
    connect: (role) => scratch.connect(role),
    drop: async () => {
      await Promise.all([owner.end(), admin.end()]);
      await scratch.drop();
    },
  };
}

type Role = 'app_owner' | 'app_runtime' | 'app_queue' | 'superuser';

export function configFor(
  database: string,
  role: Role,
  via: 'direct' | 'pooler' = 'direct',
): DbConfig {
  const { host = '', port = 0, user = '', password } = localConnection({ role, via, database });
  return { host, port, user, database, password: new Secret(password as string) };
}

/** Short enough that the lease of the migration suffices, as with the default. */
export const LIMITS = { transactionTimeoutMs: 20_000, answerTimeoutMs: 2_000 };

export interface Pools {
  readonly db: Db;
  readonly queue: QueueDatabase;
  close(): Promise<void>;
}

/** As the composition root makes them: straight to PostgreSQL. */
export async function openPools(database: string): Promise<Pools> {
  const db = await createDb({
    ...configFor(database, 'app_runtime'),
    ...LIMITS,
    poolSize: 4,
  });
  const queue = await createQueueDatabase(configFor(database, 'app_queue'));
  return {
    ...{ db, queue },
    close: async () => {
      await Promise.all([db.close(), queue.close()]);
    },
  };
}

export interface RunningWorker extends EventWorker {
  readonly entries: readonly LogEntry[];
}

export async function runWorker(
  { db, queue }: Pick<Pools, 'db' | 'queue'>,
  consumers: readonly Consumer[],
  options: { superviseSeconds?: number; log?: (entry: LogEntry) => void } = {},
): Promise<RunningWorker> {
  const entries: LogEntry[] = [];
  const worker = await startWorker({
    ...{ db, queue, consumers, limits: LIMITS },
    log: (entry) => {
      entries.push(entry);
      options.log?.(entry);
    },
    describeError: (error) => {
      const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
      return { error: name, code };
    },
    intervals: { pollSeconds: 0.5, superviseSeconds: options.superviseSeconds ?? 1 },
  });
  return { ...worker, entries };
}

export async function until(what: string, holds: () => Promise<boolean>, limitMs = 30_000) {
  const started = performance.now();
  while (!(await holds())) {
    if (performance.now() - started > limitMs) throw new Error(`Never happened: ${what}`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

export const contextOf = (
  db: Db,
  tenantId: string,
  actor: TenantContextInput['actor'],
): TenantContext => issueTenantContext(db, { tenantId, actor, requestId: newId() });

/** A row of the tenant of `tx`: the change an event reports, or the effect of a consumer. */
export async function addNode(tx: TenantTx, tenantId: string, name: string): Promise<string> {
  const id = newId();
  await sql`INSERT INTO app.org_node (tenant_id, id, type, name)
            VALUES (${tenantId}, ${id}, 'legal_entity', ${name})`.execute(tx);
  return id;
}

/** One effect more each time it runs: nothing but the marker keeps a second one out. */
export const addEffect = (tx: TenantTx, { tenantId }: TenantContext, nodeId: string) =>
  addNode(tx, tenantId, `effect ${nodeId} ${newId()}`);

export const makeQueue = async (
  { owner }: TestDatabase,
  name: string,
  event: EventDefinition = Noted,
): Promise<void> => {
  await owner.query('SELECT app.create_event_consumer($1, $2)', [name, event.type]);
};

interface Fixture {
  readonly tenants: readonly { readonly id: string }[];
  readonly memberships: readonly {
    readonly id: string;
    readonly tenantId: string;
    readonly userId: string;
    readonly status: 'active' | 'inactive';
  }[];
}

/** The two tenants of the fixture, an active member of each, and an inactive one of the first. */
export function people({ tenants, memberships }: Fixture) {
  const [acme = '', borea = ''] = tenants.map(({ id }) => id);
  const memberOf = (tenantId: string, status: 'active' | 'inactive') => {
    // Somebody of this tenant alone.
    const found = memberships.find(
      (m) =>
        m.tenantId === tenantId &&
        m.status === status &&
        memberships.filter(({ userId }) => userId === m.userId).length === 1,
    );
    if (!found) throw new Error('The fixture has no such member');
    return { type: 'human', userId: found.userId, membershipId: found.id } as const;
  };
  return {
    ...{ acme, borea },
    member: memberOf(acme, 'active'),
    boreaMember: memberOf(borea, 'active'),
    formerMember: memberOf(acme, 'inactive'),
  };
}
