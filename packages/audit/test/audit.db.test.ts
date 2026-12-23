/** The audit tables and the functions that write them, against the real database. */
import { Secret } from '@aibos/config';
import {
  MAX_ACTION_KEY_CHARS,
  MAX_PERMISSION_CHARS,
  newId,
  type TenantContext,
} from '@aibos/contracts';
import { NestedTenantTxError, TenantTxAbortedError, type Db, type TenantTx } from '@aibos/db';
import { createAuthDb, createDb, issueTenantContext, type AuthDb } from '@aibos/db/bootstrap';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AuditEntryError,
  diffFields,
  recordAudit,
  recordDenied,
  recordPlatformAudit,
  type AuditEntry,
  type PlatformAuditEntry,
} from '../src/index.ts';

const ROOTS = ['platform', 'audit'].map((name) =>
  resolve(repositoryRoot, `packages/${name}/migrations`),
);
const APPEND_ONLY = 'audit records are append-only';
const TABLES = ['app.audit_event', 'app.platform_audit_event'] as const;

let scratch: ScratchDb;
let db: Db;
let auth: AuthDb;
type Client = Awaited<ReturnType<ScratchDb['connect']>>;
let superuser: Client;
let owner: Client;
let runtime: Client;
let preLogin: Client;

const configFor = (role: 'app_runtime' | 'app_auth', database = scratch.name) => {
  const target = { role, database, via: 'pooler' } as const;
  const { host = '', port = 0, user = '', password } = localConnection(target);
  return { host, port, user, database, password: new Secret(password as string) };
};

interface Tenant {
  readonly id: string;
  readonly ctx: TenantContext;
}

const contextOf = (tenantId: string, on: Db = db) =>
  issueTenantContext(on, {
    tenantId,
    actor: { type: 'system', name: 'audit-test' },
    requestId: newId(),
  });

/** A tenant of its own, written by the superuser. */
async function newTenant(client: Client = superuser, on: Db = db): Promise<Tenant> {
  const id = newId();
  await client.query(
    `INSERT INTO app.tenant (id, slug, name, locale, base_currency)
     VALUES ($1, $2, 'T', 'en', 'EUR')`,
    [id, `t-${id}`],
  );
  return { id, ctx: contextOf(id, on) };
}

const entry = (change: Partial<AuditEntry> = {}): AuditEntry => ({
  actionKey: 'sample.account.update',
  actionVersion: 1,
  resourceType: 'account',
  resourceId: newId(),
  outcome: 'succeeded',
  ...change,
});

const events = async (tenantId: string, client: Client = superuser) =>
  (
    await client.query<Record<string, unknown>>(
      'SELECT * FROM app.audit_event WHERE tenant_id = $1 ORDER BY occurred_at, id',
      [tenantId],
    )
  ).rows;

type TenantTable = { 'app.tenant': { id: string; name: string } };
const rename = (tx: TenantTx, name: string) =>
  tx.$extendTables<TenantTable>().updateTable('app.tenant').set({ name }).execute();
const nameOf = async (tenantId: string) =>
  (await superuser.query<{ name: string }>('SELECT name FROM app.tenant WHERE id = $1', [tenantId]))
    .rows[0]?.name;

const record = (event: PlatformAuditEntry) =>
  auth.withAuthTx((tx) => recordPlatformAudit(tx, event));
const platformRows = async (requestId: string) =>
  (
    await superuser.query<Record<string, unknown>>(
      'SELECT * FROM app.platform_audit_event WHERE request_id = $1',
      [requestId],
    )
  ).rows;

beforeAll(async () => {
  scratch = await createScratchDatabase({ migrationRoots: ROOTS });
  superuser = await scratch.connect('superuser');
  owner = await scratch.connect('app_owner');
  runtime = await scratch.connect('app_runtime');
  preLogin = await scratch.connect('app_auth');
  db = await createDb(configFor('app_runtime'));
  auth = await createAuthDb(configFor('app_auth'));
});

afterAll(async () => {
  await Promise.all([db.close(), auth.close()]);
  await Promise.all([superuser.end(), owner.end(), runtime.end(), preLogin.end()]);
  await scratch.drop();
});

/** Each statement that would change or remove what is there. */
const CHANGES = (table: string) => [
  `UPDATE ${table} SET request_id = request_id`,
  `DELETE FROM ${table}`,
  `TRUNCATE ${table}`,
  `MERGE INTO ${table} t USING (SELECT 1) one ON true WHEN MATCHED THEN DELETE`,
];

async function seedBoth(): Promise<Tenant> {
  const tenant = await newTenant();
  await db.withTenantTx(tenant.ctx, (tx) => recordAudit(tx, tenant.ctx, entry()));
  await record({ eventKey: 'auth.sign_out', outcome: 'succeeded', requestId: newId() });
  return tenant;
}

const contents = async (table: string): Promise<unknown[]> =>
  (await superuser.query<Record<string, unknown>>(`SELECT * FROM ${table} ORDER BY id`)).rows;

/** `work` inside a transaction that is rolled back. */
async function undone(client: Client, work: () => Promise<void>) {
  await client.query('BEGIN');
  try {
    await work();
  } finally {
    await client.query('ROLLBACK');
  }
}

describe('the tables are append-only', () => {
  it.each(TABLES)('refuse app_runtime and app_auth every change of %s', async (table) => {
    await seedBoth();
    const before = await contents(table);
    for (const client of [runtime, preLogin]) {
      for (const statement of CHANGES(table)) {
        await undone(client, async () => {
          await expect(client.query(statement), statement).rejects.toMatchObject({
            code: '42501',
          });
        });
      }
    }
    expect(await contents(table)).toEqual(before);
  });

  it.each(TABLES)('let the owner reach no row of %s, and truncate none', async (table) => {
    await seedBoth();
    const before = await contents(table);
    await undone(owner, async () => {
      // Row-level security is forced and no policy is the owner's: there is nothing to change.
      expect((await owner.query(`UPDATE ${table} SET request_id = request_id`)).rowCount).toBe(0);
      expect((await owner.query(`DELETE FROM ${table}`)).rowCount).toBe(0);
      await expect(owner.query(`TRUNCATE ${table}`)).rejects.toThrow(APPEND_ONLY);
    });
    expect(await contents(table)).toEqual(before);
  });

  // The owner can lift row-level security, and a superuser is above it: then the triggers refuse.
  it.each(TABLES)('refuse whoever reaches a row of %s', async (table) => {
    await seedBoth();
    const before = await contents(table);
    for (const statement of CHANGES(table)) {
      await undone(superuser, async () => {
        await expect(superuser.query(statement), statement).rejects.toThrow(APPEND_ONLY);
      });
      await undone(owner, async () => {
        await owner.query(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`);
        await expect(owner.query(statement), statement).rejects.toThrow(APPEND_ONLY);
      });
    }
    expect(await contents(table)).toEqual(before);
  });

  // Red control: it is the trigger that stops them.
  it.each([
    ['app.audit_event', 'audit_event_append_only', 'audit_event_no_truncate'],
    [
      'app.platform_audit_event',
      'platform_audit_event_append_only',
      'platform_audit_event_no_truncate',
    ],
  ])('lose the rows of %s to the owner once the triggers are gone', async (table, row, all) => {
    await seedBoth();
    await undone(owner, async () => {
      await owner.query(
        `ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY; DROP TRIGGER ${row} ON ${table}`,
      );
      expect((await owner.query(`DELETE FROM ${table}`)).rowCount).toBeGreaterThan(0);
    });
    await undone(owner, async () => {
      await owner.query(`DROP TRIGGER ${all} ON ${table}; TRUNCATE ${table}`);
    });
    // The control of the control: rolled back, the triggers refuse again.
    await undone(superuser, async () => {
      await expect(superuser.query(`DELETE FROM ${table}`)).rejects.toThrow(APPEND_ONLY);
    });
  });
});

describe('the time of an event', () => {
  it.each(['2001-01-01', 'infinity', 'now'])(
    "is the database's: app_runtime cannot write %s",
    async (when) => {
      const tenant = await newTenant();
      const call = db.withTenantTx(tenant.ctx, (tx) =>
        tx
          .$extendTables<{ 'app.audit_event': Record<string, unknown> }>()
          .insertInto('app.audit_event')
          .values({
            ...{ tenant_id: tenant.id, id: newId(), actor_type: 'system' },
            ...{ action_key: 'a', action_version: 1, resource_type: 'r', outcome: 'succeeded' },
            ...{ request_id: newId(), occurred_at: when },
          })
          .execute(),
      );
      await expect(call).rejects.toMatchObject({ code: '42501' });
      expect(await events(tenant.id)).toEqual([]);
    },
  );
});

// What the leak gate does not look at.
describe('the shape of the tables', () => {
  const ofAudit = "c.relnamespace = 'app'::regnamespace AND c.relname LIKE '%audit_event'";
  const persistence = async () =>
    (
      await superuser.query<Record<string, string>>(
        `SELECT c.relname::text AS table, c.relpersistence::text AS kept FROM pg_class c
         WHERE ${ofAudit} AND c.relkind = 'r' ORDER BY 1`,
      )
    ).rows;
  const defaults = async () =>
    (
      await superuser.query<Record<string, string>>(
        `SELECT c.relname || '.' || a.attname AS column, pg_get_expr(d.adbin, d.adrelid) AS value
         FROM pg_attrdef d JOIN pg_class c ON c.oid = d.adrelid
         JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
         WHERE ${ofAudit} ORDER BY 1`,
      )
    ).rows;
  const checks = async () =>
    (
      await superuser.query<{ name: string; definition: string; valid: boolean }>(
        `SELECT k.conname::text AS name, pg_get_constraintdef(k.oid) AS definition,
                k.convalidated AS valid
         FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
         WHERE ${ofAudit} AND k.contype = 'c' ORDER BY 1`,
      )
    ).rows;

  it('is permanent: neither table is unlogged or temporary', async () => {
    expect(await persistence()).toEqual([
      { table: 'audit_event', kept: 'p' },
      { table: 'platform_audit_event', kept: 'p' },
    ]);
  });

  it('has exactly these defaults', async () => {
    expect(await defaults()).toEqual([
      {
        column: 'audit_event.actor_id',
        value: "NULLIF(current_setting('app.actor_id'::text, true), ''::text)",
      },
      { column: 'audit_event.content_refs', value: "'[]'::jsonb" },
      { column: 'audit_event.field_changes', value: "'[]'::jsonb" },
      { column: 'audit_event.occurred_at', value: 'clock_timestamp()' },
      { column: 'platform_audit_event.occurred_at', value: 'clock_timestamp()' },
    ]);
  });

  it('has exactly these check constraints, each validated', async () => {
    const rows = await checks();
    expect(rows.every(({ valid }) => valid)).toBe(true);
    expect(rows.map(({ name, definition }) => `${name} ${definition}`)).toMatchInlineSnapshot(`
      [
        "audit_event_action_key_check CHECK ((action_key <> ''::text))",
        "audit_event_action_version_check CHECK ((action_version > 0))",
        "audit_event_actor_check CHECK (
      CASE
          WHEN (actor_type = 'system'::text) THEN starts_with(actor_id, 'system:'::text)
          ELSE (actor_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text)
      END)",
        "audit_event_actor_type_check CHECK ((actor_type = ANY (ARRAY['human'::text, 'agent'::text, 'system'::text, 'support'::text])))",
        "audit_event_content_refs_check CHECK ((jsonb_typeof(content_refs) = 'array'::text))",
        "audit_event_field_changes_check CHECK ((jsonb_typeof(field_changes) = 'array'::text))",
        "audit_event_outcome_check CHECK ((outcome = ANY (ARRAY['succeeded'::text, 'denied'::text, 'failed'::text])))",
        "audit_event_resource_type_check CHECK ((resource_type <> ''::text))",
        "platform_audit_event_client_ip_prefix_check CHECK ((masklen((client_ip_prefix)::inet) =
      CASE family((client_ip_prefix)::inet)
          WHEN 4 THEN 24
          ELSE 48
      END))",
        "platform_audit_event_event_key_check CHECK ((event_key ~ '^[a-z][a-z_.]{0,62}$'::text))",
        "platform_audit_event_outcome_check CHECK ((outcome = ANY (ARRAY['requested'::text, 'succeeded'::text, 'failed'::text, 'denied'::text])))",
        "platform_audit_event_reason_code_check CHECK ((reason_code ~ '^[a-z][a-z_]{0,62}$'::text))",
      ]
    `);
  });

  it.each(['DROP DEFAULT', "SET DEFAULT 'system:somebody'"])(
    'would see the default of the actor after %s',
    async (change) => {
      const before = await defaults();
      await superuser.query('BEGIN');
      try {
        await superuser.query(`ALTER TABLE app.audit_event ALTER actor_id ${change}`);
        expect(await defaults()).not.toEqual(before);
      } finally {
        await superuser.query('ROLLBACK');
      }
    },
  );

  // Red control: each of the three readings changes with what it is there to notice.
  it('would see an unlogged table, a lost default and a lost constraint', async () => {
    const before = [await persistence(), await defaults(), await checks()];
    await superuser.query('BEGIN');
    try {
      await superuser.query(
        `ALTER TABLE app.platform_audit_event SET UNLOGGED;
         ALTER TABLE app.audit_event ALTER occurred_at DROP DEFAULT;
         ALTER TABLE app.audit_event DROP CONSTRAINT audit_event_outcome_check`,
      );
      const after = [await persistence(), await defaults(), await checks()];
      for (const [i, reading] of after.entries()) expect(reading).not.toEqual(before[i]);
    } finally {
      await superuser.query('ROLLBACK');
    }
  });
});

describe('who acted', () => {
  /** What code in a transaction could write by itself, past `recordAudit`. */
  const insert = (tenant: Tenant, ctx: TenantContext, columns: Record<string, unknown>) =>
    db.withTenantTx(ctx, (tx) =>
      tx
        .$extendTables<{ 'app.audit_event': Record<string, unknown> }>()
        .insertInto('app.audit_event')
        .values({
          ...{ tenant_id: tenant.id, id: newId(), action_key: 'a', action_version: 1 },
          ...{ resource_type: 'r', outcome: 'succeeded', request_id: newId() },
          ...columns,
        })
        .execute(),
    );
  const person = (tenant: Tenant) =>
    issueTenantContext(db, {
      tenantId: tenant.id,
      actor: { type: 'human', userId: newId(), membershipId: newId() },
      requestId: newId(),
    });

  it('cannot be named by app_runtime', async () => {
    const tenant = await newTenant();
    const call = insert(tenant, tenant.ctx, { actor_type: 'system', actor_id: 'system:other' });
    await expect(call).rejects.toMatchObject({ code: '42501' });
    expect(await events(tenant.id)).toEqual([]);
  });

  it('cannot be a type that the id does not fit, either way', async () => {
    const tenant = await newTenant();
    const mismatches = [
      // A job's name under the type of a person, and a person's id under the type of a job.
      insert(tenant, tenant.ctx, { actor_type: 'human' }),
      insert(tenant, person(tenant), { actor_type: 'system' }),
    ];
    for (const call of mismatches) {
      await expect(call).rejects.toMatchObject({
        code: '23514',
        constraint: 'audit_event_actor_check',
      });
    }
    await insert(tenant, tenant.ctx, { actor_type: 'system' });
    await insert(tenant, person(tenant), { actor_type: 'human' });
    expect(await events(tenant.id)).toHaveLength(2);
  });

  it.each(['human', 'agent', 'support'])('is an id for %s', async (type) => {
    const tenant = await newTenant();
    const call = superuser.query(
      `INSERT INTO app.audit_event (tenant_id, id, actor_type, actor_id, action_key,
         action_version, resource_type, outcome, request_id)
       VALUES ($1, $2, $3, 'somebody', 'a', 1, 'r', 'succeeded', $2)`,
      [tenant.id, newId(), type],
    );
    await expect(call).rejects.toMatchObject({ constraint: 'audit_event_actor_check' });
  });

  // Nobody set the actor: the default is null and not an empty text.
  it('is refused where no transaction was opened for anybody', async () => {
    const tenant = await newTenant();
    const call = superuser.query(
      `INSERT INTO app.audit_event (tenant_id, id, actor_type, action_key, action_version,
         resource_type, outcome, request_id)
       VALUES ($1, $2, 'system', 'a', 1, 'r', 'succeeded', $2)`,
      [tenant.id, newId()],
    );
    await expect(call).rejects.toMatchObject({ code: '23502', column: 'actor_id' });
  });
});

describe('the grants', () => {
  it('are what the catalog says, and no more', async () => {
    const { rows } = await superuser.query<Record<string, string>>(
      `SELECT c.relname::text AS table, r.rolname::text AS role, a.privilege_type AS privilege,
              'table' AS level
       FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a JOIN pg_roles r ON r.oid = a.grantee
       WHERE c.relnamespace = 'app'::regnamespace AND c.relname LIKE '%audit_event'
         AND r.rolname <> 'app_owner'
       UNION ALL
       SELECT c.relname, r.rolname, a.privilege_type,
              'columns ' || string_agg(t.attname, ',' ORDER BY t.attname)
       FROM pg_class c JOIN pg_attribute t ON t.attrelid = c.oid
       CROSS JOIN LATERAL aclexplode(t.attacl) a JOIN pg_roles r ON r.oid = a.grantee
       WHERE c.relnamespace = 'app'::regnamespace AND c.relname LIKE '%audit_event'
       GROUP BY c.relname, r.rolname, a.privilege_type
       ORDER BY 1, 2, 3`,
    );
    const columns = 'columns client_ip_prefix,event_key,id,outcome,reason_code,request_id,user_id';
    const written =
      'columns action_key,action_version,actor_type,content_refs,field_changes,id,' +
      'idempotency_key,on_behalf_of,outcome,reason,request_id,resource_id,resource_type,tenant_id';
    expect(rows).toEqual([
      { table: 'audit_event', role: 'app_runtime', privilege: 'INSERT', level: written },
      { table: 'audit_event', role: 'app_runtime', privilege: 'SELECT', level: 'table' },
      { table: 'platform_audit_event', role: 'app_auth', privilege: 'INSERT', level: columns },
    ]);
  });

  it('let nobody but the owner execute the trigger function', async () => {
    const { rows } = await superuser.query(
      `SELECT r.rolname FROM pg_roles r
       WHERE r.rolname IN ('app_runtime', 'app_auth')
         AND has_function_privilege(r.oid, 'app.refuse_audit_change()', 'EXECUTE')`,
    );
    expect(rows).toEqual([]);
  });

  it('let app_auth add a platform event and read none, its own included', async () => {
    const requestId = newId();
    await record({ eventKey: 'auth.sign_out', outcome: 'succeeded', requestId });
    expect(await platformRows(requestId)).toHaveLength(1);
    const read = preLogin.query('SELECT id FROM app.platform_audit_event');
    await expect(read).rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query('SELECT id FROM app.platform_audit_event')).rejects.toMatchObject({
      code: '42501',
    });
    const write = db.withTenantTx((await newTenant()).ctx, (tx) =>
      recordPlatformAudit(tx, { eventKey: 'auth.sign_out', outcome: 'succeeded', requestId }),
    );
    await expect(write).rejects.toMatchObject({ code: '42501' });
  });
});

describe('recordAudit', () => {
  it('takes tenant, actor, on-behalf-of and request id from the context', async () => {
    const tenant = await newTenant();
    const [userId, membershipId, serviceIdentityId] = [newId(), newId(), newId()];
    const actors = [
      { type: 'human', userId, membershipId },
      { type: 'agent', serviceIdentityId, onBehalfOf: { userId, membershipId } },
      { type: 'agent', serviceIdentityId },
      { type: 'system', name: 'audit-test' },
    ];
    for (const actor of actors) {
      const requestId = newId();
      const ctx = issueTenantContext(db, { tenantId: tenant.id, actor, requestId } as never);
      const written = entry({ reason: 'sample.account.update', idempotencyKey: 'key-1' });
      await db.withTenantTx(ctx, (tx) => recordAudit(tx, ctx, written));
    }
    const rows = await events(tenant.id);
    // `actor_id` is what the gate's opener set: the membership of a person, not the user.
    expect(rows.map((row) => [row['actor_type'], row['actor_id'], row['on_behalf_of']])).toEqual([
      ['human', membershipId, null],
      ['agent', serviceIdentityId, userId],
      ['agent', serviceIdentityId, null],
      ['system', 'system:audit-test', null],
    ]);
    expect(rows[0]).toMatchObject({ tenant_id: tenant.id, idempotency_key: 'key-1' });
    expect(new Set(rows.map((row) => row['request_id'])).size).toBe(4);
  });

  it.each([
    ['tenantId', newId()],
    ['tenant_id', newId()],
    ['actor', { type: 'system', name: 'root' }],
    ['actorId', 'root'],
    ['actorType', 'support'],
    ['onBehalfOf', newId()],
    ['requestId', newId()],
    ['occurredAt', '2000-01-01'],
  ])('refuses an entry that names %s, in type and at run time', async (field, value) => {
    const tenant = await newTenant();
    const forged = { ...entry(), [field]: value };
    const call = db.withTenantTx(tenant.ctx, (tx) => recordAudit(tx, tenant.ctx, forged));
    await expect(call).rejects.toThrow(AuditEntryError);
    expect(await events(tenant.id)).toEqual([]);
    const typed: AuditEntry = {
      ...entry(),
      // @ts-expect-error an entry has no field of the context
      tenantId: value,
    };
    expect(typed).toBeDefined();
  });

  it('cannot be used to write into another tenant than the transaction is for', async () => {
    const [a, b] = [await newTenant(), await newTenant()];
    const call = db.withTenantTx(a.ctx, (tx) => recordAudit(tx, b.ctx, entry()));
    await expect(call).rejects.toMatchObject({ problem: 'context' });
    expect([await events(a.id), await events(b.id)]).toEqual([[], []]);
  });

  it.each<[string, (tenant: Tenant) => TenantContext]>([
    ['a copy of its own context', ({ ctx }) => ({ ...ctx })],
    [
      'a copy with another person and request',
      ({ ctx }) => ({
        ...ctx,
        actor: { type: 'human', userId: newId(), membershipId: newId() } as never,
        requestId: newId() as never,
      }),
    ],
    ['the context of another request of the tenant', ({ id }) => contextOf(id)],
  ])('refuses %s, and commits nothing also when swallowed', async (_, other) => {
    const tenant = await newTenant();
    for (const swallowed of [false, true]) {
      const call = db.withTenantTx(tenant.ctx, async (tx) => {
        await rename(tx, 'changed');
        const written = recordAudit(tx, other(tenant), entry());
        await (swallowed ? written.catch(() => undefined) : written);
      });
      await (swallowed
        ? expect(call).rejects.toThrow(TenantTxAbortedError)
        : expect(call).rejects.toMatchObject({ name: 'AuditEntryError', problem: 'context' }));
      expect([await nameOf(tenant.id), await events(tenant.id)]).toEqual(['T', []]);
    }
  });

  it('writes a field path, and a reason as long as the longest permission name', async () => {
    const tenant = await newTenant();
    const reason = `a.b.${'c'.repeat(MAX_PERMISSION_CHARS - 4)}`;
    const fieldChanges = [{ field: 'lines.0.account_id', masked: true as const }];
    await db.withTenantTx(tenant.ctx, (tx) =>
      recordAudit(tx, tenant.ctx, entry({ reason, fieldChanges })),
    );
    expect(await events(tenant.id)).toHaveLength(1);
    const longer = db.withTenantTx(tenant.ctx, (tx) =>
      recordAudit(tx, tenant.ctx, entry({ reason: `${reason}c` })),
    );
    await expect(longer).rejects.toMatchObject({ name: 'AuditEntryError' });
  });

  it('writes an action as long as the longest route id, and no longer', async () => {
    const tenant = await newTenant();
    const write = (length: number) =>
      db.withTenantTx(tenant.ctx, (tx) =>
        recordAudit(tx, tenant.ctx, entry({ actionKey: `a.${'b'.repeat(length - 2)}` })),
      );
    await write(MAX_ACTION_KEY_CHARS);
    await expect(write(MAX_ACTION_KEY_CHARS + 1)).rejects.toMatchObject({
      name: 'AuditEntryError',
    });
    expect(await events(tenant.id)).toHaveLength(1);
  });

  it('refuses a transaction before a tenant is chosen, with no context at all', async () => {
    const call = auth.withAuthTx((tx) =>
      recordAudit(tx as unknown as TenantTx, undefined as never, entry()),
    );
    await expect(call).rejects.toMatchObject({ name: 'AuditEntryError', problem: 'context' });
  });

  it('writes through any handle made of the transaction', async () => {
    const tenant = await newTenant();
    await db.withTenantTx(tenant.ctx, async (tx) => {
      const handles = [tx.$extendTables<TenantTable>(), tx.withSchema('app'), tx.withoutPlugins()];
      for (const handle of handles) await recordAudit(handle as TenantTx, tenant.ctx, entry());
    });
    expect(await events(tenant.id)).toHaveLength(3);
  });

  it('refuses a transaction that is over', async () => {
    const tenant = await newTenant();
    const kept = await db.withTenantTx(tenant.ctx, (tx) => Promise.resolve(tx));
    const call = recordAudit(kept, tenant.ctx, entry());
    await expect(call).rejects.toMatchObject({ problem: 'context' });
    expect(await events(tenant.id)).toEqual([]);
  });

  it('shows a tenant its own events and no other', async () => {
    const [a, b] = [await newTenant(), await newTenant()];
    await db.withTenantTx(a.ctx, (tx) => recordAudit(tx, a.ctx, entry()));
    const read = (tenant: Tenant) =>
      db.withTenantTx(tenant.ctx, (tx) =>
        tx
          .$extendTables<{ 'app.audit_event': { tenant_id: string } }>()
          .selectFrom('app.audit_event')
          .select('tenant_id')
          .execute(),
      );
    expect(await read(a)).toEqual([{ tenant_id: a.id }]);
    expect(await read(b)).toEqual([]);
  });

  it('commits the change and its event together', async () => {
    const tenant = await newTenant();
    await db.withTenantTx(tenant.ctx, async (tx) => {
      await rename(tx, 'changed');
      await recordAudit(tx, tenant.ctx, entry());
    });
    expect([await nameOf(tenant.id), (await events(tenant.id)).length]).toEqual(['changed', 1]);
  });

  it('leaves no event of a change that was rolled back', async () => {
    const tenant = await newTenant();
    const call = db.withTenantTx(tenant.ctx, async (tx) => {
      await rename(tx, 'changed');
      await recordAudit(tx, tenant.ctx, entry());
      throw new Error('after both');
    });
    await expect(call).rejects.toThrow('after both');
    expect([await nameOf(tenant.id), await events(tenant.id)]).toEqual(['T', []]);
  });

  it.each<[string, Partial<AuditEntry>]>([
    ['an entry that is not acceptable', { actionKey: 'free text is not a key' }],
    [
      'a row that the database refuses',
      { fieldChanges: [{ field: 'f', old: '\u0000', new: null }] },
    ],
  ])('commits no change where its event cannot be written: %s', async (_, change) => {
    const tenant = await newTenant();
    for (const swallowed of [false, true]) {
      const call = db.withTenantTx(tenant.ctx, async (tx) => {
        await rename(tx, 'changed');
        const written = recordAudit(tx, tenant.ctx, entry(change));
        await (swallowed ? written.catch(() => undefined) : written);
      });
      // A caller that hides the failure commits nothing either.
      await (swallowed
        ? expect(call).rejects.toThrow(TenantTxAbortedError)
        : expect(call).rejects.toThrow());
      expect([await nameOf(tenant.id), await events(tenant.id)]).toEqual(['T', []]);
    }
  });

  it.each<[string, Partial<AuditEntry>]>([
    [
      'too many fields',
      {
        fieldChanges: Array.from({ length: 101 }, (_, i) => ({
          field: `f${String(i)}`,
          masked: true as const,
        })),
      },
    ],
    [
      'too many references',
      { contentRefs: Array.from({ length: 101 }, () => ({ type: 'note', id: newId() })) },
    ],
    [
      'too many bytes',
      {
        fieldChanges: Array.from({ length: 100 }, (_, i) => ({
          ...{ field: `f${String(i)}`, old: 'ü'.repeat(500), new: null },
        })),
      },
    ],
    ['a long value', { fieldChanges: [{ field: 'f', old: 'x'.repeat(501), new: null }] }],
    ['a long list', { fieldChanges: [{ field: 'f', old: null, new: Array<number>(251).fill(1) }] }],
  ])('refuses %s with a typed error, and cuts nothing', async (_, change) => {
    const tenant = await newTenant();
    const call = db.withTenantTx(tenant.ctx, (tx) => recordAudit(tx, tenant.ctx, entry(change)));
    await expect(call).rejects.toMatchObject({ name: 'AuditEntryError', problem: 'too-large' });
    expect(await events(tenant.id)).toEqual([]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['an object as a value', { fieldChanges: [{ field: 'f', old: { apiKey: 'x' }, new: null }] }],
    ['an object in a list', { fieldChanges: [{ field: 'f', old: null, new: [{ a: 1 }] }] }],
    ['a reason in words', { reason: 'wrong password' }],
    ['an address as a reason', { reason: 'someone@example.test' }],
    ['an IP address as a reason', { reason: '203.0.113.7' }],
    ['an address as an idempotency key', { idempotencyKey: 'someone@example.test' }],
    ['words as an idempotency key', { idempotencyKey: 'two words' }],
    ['a long idempotency key', { idempotencyKey: 'x'.repeat(129) }],
    ['words as a field', { fieldChanges: [{ field: 'called the customer', masked: true }] }],
    ['an address as a field', { fieldChanges: [{ field: 'a@example.test', masked: true }] }],
    ['a field that ends in a dot', { fieldChanges: [{ field: 'name.', old: null, new: 'x' }] }],
  ])('refuses %s', async (_, change) => {
    const tenant = await newTenant();
    const call = db.withTenantTx(tenant.ctx, (tx) => recordAudit(tx, tenant.ctx, entry(change)));
    await expect(call).rejects.toMatchObject({ name: 'AuditEntryError', problem: 'invalid' });
    expect(await events(tenant.id)).toEqual([]);
  });

  it('stores field changes and references as they are given', async () => {
    const tenant = await newTenant();
    const fieldChanges = diffFields(
      { name: 'old', phone: '1' },
      { name: 'new', phone: '2' },
      { name: 'normal', phone: 'sensitive' },
    );
    const contentRefs = [{ type: 'document', id: newId() }];
    await db.withTenantTx(tenant.ctx, (tx) =>
      recordAudit(tx, tenant.ctx, entry({ fieldChanges, contentRefs })),
    );
    expect((await events(tenant.id))[0]).toMatchObject({
      field_changes: fieldChanges,
      content_refs: contentRefs,
    });
  });
});

describe('recordDenied', () => {
  const failures: unknown[] = [];
  const failed = (error: unknown) => failures.push(error);
  const denial = { actionKey: 'sample.account.update', actionVersion: 1, resourceType: 'account' };

  it('leaves an event although the operation was rolled back', async () => {
    const tenant = await newTenant();
    const operation = db.withTenantTx(tenant.ctx, async (tx) => {
      await rename(tx, 'changed');
      throw new Error('denied');
    });
    await expect(operation).rejects.toThrow('denied');
    await recordDenied(db, tenant.ctx, denial, failed);
    expect(await nameOf(tenant.id)).toBe('T');
    expect(await events(tenant.id)).toMatchObject([{ outcome: 'denied' }]);
    expect(failures).toEqual([]);
  });

  it('writes denied whatever the entry says', async () => {
    const tenant = await newTenant();
    await recordDenied(db, tenant.ctx, { ...denial, outcome: 'succeeded' } as never, failed);
    expect(await events(tenant.id)).toMatchObject([{ outcome: 'denied' }]);
  });

  it('does not reject where it cannot write, and tells', async () => {
    const tenant = await newTenant();
    failures.length = 0;
    await db.withTenantTx(tenant.ctx, async () => {
      await recordDenied(db, tenant.ctx, denial, failed);
    });
    await recordDenied(db, { ...tenant.ctx }, denial, failed);
    await recordDenied(db, tenant.ctx, { ...denial, actionKey: '' }, failed);
    expect(failures.map((error) => (error as Error).name)).toEqual([
      NestedTenantTxError.name,
      'TenantContextError',
      'AuditEntryError',
    ]);
    expect(await events(tenant.id)).toEqual([]);
  });
});

describe('recordPlatformAudit', () => {
  it('keeps neither the address of a failed sign-in nor the whole IP address', async () => {
    const requestId = newId();
    const email = `nobody-${newId()}@example.test`;
    await record({
      ...{ eventKey: 'auth.sign_in', outcome: 'failed', requestId },
      ...{ userId: null, reasonCode: 'bad_credentials', clientIp: '203.0.113.77' },
    });
    const [row] = await platformRows(requestId);
    expect(row).toMatchObject({ user_id: null, client_ip_prefix: '203.0.113.0/24' });
    expect(JSON.stringify(row)).not.toContain('113.77');
    // There is no field for it.
    const withAddress = { eventKey: 'auth.sign_in', outcome: 'failed', requestId, email } as const;
    await expect(record(withAddress)).rejects.toThrow(AuditEntryError);
    expect(JSON.stringify(await platformRows(requestId))).not.toContain(email);
  });

  it.each<[string, Record<string, unknown>]>([
    ['an unknown event', { eventKey: 'auth.other' }],
    ['a reason in words', { reasonCode: 'wrong password for a@example.test' }],
    ['a user that is no id', { userId: 'a@example.test' }],
  ])('refuses %s', async (_, change) => {
    const requestId = newId();
    const event = { eventKey: 'auth.sign_in', outcome: 'failed', requestId, ...change };
    await expect(record(event as PlatformAuditEntry)).rejects.toThrow(AuditEntryError);
    expect(await platformRows(requestId)).toEqual([]);
  });

  // The function shortens the address; the table does not rely on it.
  it.each(['203.0.113.77/32', '2001:db8::1/128', '203.0.0.0/16'])(
    'cannot be made to store %s',
    async (address) => {
      const call = preLogin.query(
        `INSERT INTO app.platform_audit_event (id, event_key, outcome, request_id, client_ip_prefix)
         VALUES ($1, 'auth.sign_in', 'failed', $1, $2)`,
        [newId(), address],
      );
      await expect(call).rejects.toMatchObject({ code: '23514' });
    },
  );

  it('stores an IPv6 network', async () => {
    const requestId = newId();
    const clientIp = '2001:db8:aaaa:bbbb::1';
    await record({ eventKey: 'auth.sign_in', outcome: 'succeeded', requestId, clientIp });
    expect(await platformRows(requestId)).toMatchObject([
      { client_ip_prefix: '2001:db8:aaaa::/48' },
    ]);
  });
});
