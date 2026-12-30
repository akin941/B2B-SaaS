/**
 * Entitlements and module states: the application through `app_runtime` and the pooler, the
 * operator as `app_owner` in a transaction of its own.
 */
import { recordAudit } from '@aibos/audit';
import { Secret } from '@aibos/config';
import { newId, type TenantContext } from '@aibos/contracts';
import type { Db, TenantTx } from '@aibos/db';
import { createDb, issueTenantContext } from '@aibos/db/bootstrap';
import {
  createScratchDatabase,
  localConnection,
  ownerTransaction,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import { sql, type RawBuilder } from 'kysely';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  disableModule,
  enableModule,
  setEntitlement,
  usableModules,
  type EntitlementChange,
  type NewEntitlement,
  type OperatorQueries,
} from '../src/index.ts';

let scratch: ScratchDb;
let superuser: Awaited<ReturnType<ScratchDb['connect']>>;
let db: Db;

beforeAll(async () => {
  scratch = await createScratchDatabase({
    migrationRoots: ['platform', 'audit'].map((name) =>
      resolve(repositoryRoot, `packages/${name}/migrations`),
    ),
  });
  superuser = await scratch.connect('superuser');
  await superuser.query(`INSERT INTO app.module (key, kind) VALUES
    ('platform', 'core'), ('audit', 'core'), ('sample', 'optional'), ('other', 'optional'), ('retired', 'optional')`);
  await superuser.query(`UPDATE app.module SET removed_at = now() WHERE key = 'retired'`);
  const target = { role: 'app_runtime', database: scratch.name, via: 'pooler' } as const;
  const { host = '', port = 0, user = '', password } = localConnection(target);
  const secret = new Secret(password as string);
  db = await createDb({ host, port, user, database: scratch.name, password: secret, poolSize: 4 });
});

afterAll(async () => {
  await Promise.all([db.close(), superuser.end()]);
  await scratch.drop();
});

/** A tenant of its own for each test. */
let tenantId: string;
beforeEach(async () => {
  tenantId = newId();
  await superuser.query(
    `INSERT INTO app.tenant (id, slug, name, locale, base_currency)
     VALUES ($1::uuid, $1::text, 'T', 'en', 'EUR')`,
    [tenantId],
  );
});

const inTenant = <T>(
  work: (tx: TenantTx, ctx: TenantContext) => Promise<T>,
  of = tenantId,
): Promise<T> => {
  const ctx = issueTenantContext(db, {
    tenantId: of,
    actor: { type: 'system', name: 'test' },
    requestId: newId(),
  });
  return db.withTenantTx(ctx, (tx) => work(tx, ctx));
};

/** The operator's write, without the runner's lock: two of them really run at once. */
const asOperator = <T>(work: (owner: OperatorQueries) => Promise<T>, of = tenantId) =>
  ownerTransaction(scratch, { tenantId: of, actorId: 'system:operator' }, work);

const FROM = new Date('2026-01-01T00:00:00Z');
const operate = (change: Partial<NewEntitlement> = {}, of = tenantId): Promise<EntitlementChange> =>
  asOperator(
    (owner) =>
      setEntitlement(owner, {
        ...{ moduleKey: 'sample', validFrom: FROM, validTo: null, limits: {} },
        expectedVersion: null,
        ...change,
      }),
    of,
  );
const grant = async (change: Partial<NewEntitlement> = {}, of = tenantId) =>
  (await operate(change, of)).after;
const enable = (expectedVersion: number | null = null, moduleKey = 'sample') =>
  inTenant((tx, ctx) => enableModule(tx, ctx, { moduleKey, expectedVersion }));
const disable = (expectedVersion: number | null) =>
  inTenant((tx, ctx) => disableModule(tx, ctx, { moduleKey: 'sample', expectedVersion }));
const usable = (of = tenantId) => inTenant((tx) => usableModules(tx), of);
const events = async () =>
  (
    await superuser.query<{ action_key: string; reason: string; field_changes: unknown }>(
      `SELECT action_key, reason, field_changes FROM app.audit_event
       WHERE tenant_id = $1 ORDER BY id`,
      [tenantId],
    )
  ).rows;
const CORE = ['audit', 'platform'];
const none = () => Promise.resolve();
const NOT_FOUND = { code: 'NOT_FOUND' };
const conflict = (reason: string) => ({ code: 'CONFLICT', params: { reason } });

describe('usable modules', () => {
  it('are the core ones, and of the others those entitled now and enabled', async () => {
    expect(await usable()).toEqual(CORE);
    await grant();
    expect(await usable()).toEqual(CORE);
    await enable();
    expect(await usable()).toEqual(['audit', 'platform', 'sample']);
    await disable(1);
    expect(await usable()).toEqual(CORE);
  });

  it('are those of the tenant of the transaction alone', async () => {
    const other = newId();
    await superuser.query(
      `INSERT INTO app.tenant (id, slug, name, locale, base_currency)
       VALUES ($1::uuid, $1::text, 'O', 'en', 'EUR')`,
      [other],
    );
    await grant();
    await enable();
    expect(await usable(other)).toEqual(CORE);
  });

  it.each([
    ['has ended', { validTo: new Date('2026-01-02T00:00:00Z') }],
    ['has not begun', { validFrom: new Date('2999-01-01T00:00:00Z') }],
  ])('lose a module whose entitlement %s, without a write to its state', async (_, period) => {
    await grant();
    await enable();
    const state = async () => {
      const { rows } = await superuser.query<Record<string, unknown>>(
        'SELECT xmin::text, * FROM app.module_state WHERE tenant_id = $1',
        [tenantId],
      );
      return rows;
    };
    const before = await state();
    await grant({ ...period, expectedVersion: 1 });
    expect(await usable()).toEqual(CORE);
    expect(await state()).toEqual(before);
    // And back, when it is renewed.
    await grant({ expectedVersion: 2 });
    expect(await usable()).toContain('sample');
  });
});

describe('a period from now', () => {
  it('begins by the clock of the database, so that the module can be enabled at once', async () => {
    await grant({ validFrom: undefined });
    const found = await inTenant(async (tx, ctx) => {
      await enableModule(tx, ctx, { moduleKey: 'sample', expectedVersion: null });
      return usableModules(tx);
    });
    expect(found).toContain('sample');
  });
});

describe('a change that names no start', () => {
  const LATER = new Date('2999-01-01T00:00:00Z');
  const scheduled = () => grant({ validFrom: LATER, limits: { seats: 1 } });

  it('keeps the start of a grant that has not begun, which stays unusable', async () => {
    await scheduled();
    const changed = await grant({
      ...{ validFrom: undefined, limits: { seats: 2 }, expectedVersion: 1 },
    });
    expect(changed.validFrom).toEqual(LATER);
    await expect(enable()).rejects.toMatchObject(conflict('module.not_entitled'));
    expect(await usable()).toEqual(CORE);
    expect((await events()).at(-1)?.field_changes).toEqual([
      { field: 'limits', old: '[["seats",1]]', new: '[["seats",2]]' },
      { field: 'version', old: 1, new: 2 },
    ]);
  });

  it('is refused where the end it gives is not after that start', async () => {
    await scheduled();
    const before = await events();
    await expect(
      grant({
        ...{ validFrom: undefined, validTo: new Date('2998-01-01T00:00:00Z') },
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', params: { fields: 'validTo' } });
    expect(await events()).toEqual(before);
  });
});

describe('a module that a migration has removed', () => {
  it('is usable by nobody, whatever its rows say', async () => {
    await grant();
    await enable();
    await superuser.query(`UPDATE app.module SET removed_at = now() WHERE key = 'sample'`);
    try {
      expect(await usable()).toEqual(CORE);
    } finally {
      await superuser.query(`UPDATE app.module SET removed_at = NULL WHERE key = 'sample'`);
    }
  });
});

describe('a change', () => {
  it('is counted in the version and written to the audit with its module', async () => {
    expect(await grant({ limits: { seats: 3 } })).toEqual({
      ...{ moduleKey: 'sample', validFrom: FROM, validTo: null },
      ...{ limits: { seats: 3 }, version: 1 },
    });
    expect((await grant({ limits: { seats: 5 }, expectedVersion: 1 })).version).toBe(2);
    expect((await enable()).version).toBe(1);
    expect((await disable(1)).version).toBe(2);
    expect((await enable(2)).version).toBe(3);
    const found = await events();
    expect(found.map(({ action_key, reason }) => [action_key, reason])).toEqual([
      ['platform.entitlement.set', 'sample'],
      ['platform.entitlement.set', 'sample'],
      ['platform.module.enable', 'sample'],
      ['platform.module.disable', 'sample'],
      ['platform.module.enable', 'sample'],
    ]);
    expect(found[1]?.field_changes).toEqual([
      { field: 'limits', old: '[["seats",3]]', new: '[["seats",5]]' },
      { field: 'version', old: 1, new: 2 },
    ]);
  });

  it.each<[string, () => Promise<unknown>, () => Promise<unknown>, object]>([
    ['an enable without an entitlement', none, () => enable(), conflict('module.not_entitled')],
    [
      'an enable with an ended entitlement',
      () => grant({ validTo: new Date('2026-01-02T00:00:00Z') }),
      () => enable(),
      conflict('module.not_entitled'),
    ],
    [
      'an enable of what is enabled',
      async () => {
        await grant();
        await enable();
      },
      () => enable(1),
      conflict('module.already_enabled'),
    ],
    [
      'a disable of a core module',
      none,
      () =>
        inTenant((tx, ctx) =>
          disableModule(tx, ctx, { moduleKey: 'platform', expectedVersion: null }),
        ),
      { code: 'VALIDATION_FAILED', params: { reason: 'module.core' } },
    ],
    [
      'an entitlement of a core module',
      none,
      () => grant({ moduleKey: 'audit' }),
      { code: 'VALIDATION_FAILED', params: { reason: 'module.core' } },
    ],
    ['an unknown module', none, () => grant({ moduleKey: 'nothing' }), { code: 'NOT_FOUND' }],
    [
      'a period that ends before it begins',
      none,
      () => grant({ validTo: new Date('2025-01-01T00:00:00Z') }),
      { code: 'VALIDATION_FAILED', params: { fields: 'validTo' } },
    ],
    [
      'a limit that is no whole number',
      none,
      () => grant({ limits: { seats: 1.5 } }),
      { code: 'VALIDATION_FAILED' },
    ],
    [
      'limits that are not named',
      () => grant({ limits: { seats: 5 } }),
      () => grant({ limits: undefined as never, expectedVersion: 1 }),
      { code: 'VALIDATION_FAILED', params: { fields: 'limits' } },
    ],
    [
      'an end that has passed, of a period from now',
      none,
      () => grant({ validFrom: undefined, validTo: new Date('2026-01-02T00:00:00Z') }),
      { code: 'VALIDATION_FAILED', params: { fields: 'validTo' } },
    ],
    [
      'a disable with a version that has passed',
      async () => {
        await grant();
        await enable();
        await disable(1);
        await enable(2);
      },
      () => disable(1),
      { code: 'VERSION_CONFLICT' },
    ],
    [
      'an enable with a version where there is no row',
      () => grant(),
      () => enable(1),
      { code: 'VERSION_CONFLICT' },
    ],
    ['an entitlement of a removed module', none, () => grant({ moduleKey: 'retired' }), NOT_FOUND],
    ['a second first grant', () => grant(), () => grant(), { code: 'VERSION_CONFLICT' }],
    [
      'a version that has passed',
      async () => {
        await grant();
        await grant({ expectedVersion: 1 });
      },
      () => grant({ expectedVersion: 1 }),
      { code: 'VERSION_CONFLICT' },
    ],
    [
      'a version where there is no row',
      none,
      () => grant({ expectedVersion: 1 }),
      { code: 'VERSION_CONFLICT' },
    ],
  ])('is refused and writes nothing for %s', async (_, arrange, attempt, error) => {
    await arrange();
    const before = await events();
    await expect(attempt()).rejects.toMatchObject(error);
    expect(await events()).toEqual(before);
  });

  it('made twice at the same moment happens once', async () => {
    const results = await Promise.allSettled([grant(), grant(), grant()]);
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    for (const result of results) {
      if (result.status === 'rejected') {
        expect(result.reason).toMatchObject({ code: 'VERSION_CONFLICT' });
      }
    }
    expect(await events()).toHaveLength(1);
  });
});

describe('the database itself', () => {
  /** Past every privilege and policy: what is left is the table's own. */
  const insert = async (moduleKey: string, limits = '{}', validTo: string | null = null) => {
    await superuser.query(
      `INSERT INTO app.entitlement (tenant_id, id, module_key, limits, valid_from, valid_to)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [tenantId, newId(), moduleKey, limits, FROM, validTo],
    );
  };

  it('takes an object of whole numbers as limits', async () => {
    await expect(insert('sample', '{"seats": 0, "max_files": 100}')).resolves.toBeUndefined();
  });

  it.each([
    '[]',
    '1',
    'null',
    '{"seats": -1}',
    '{"seats": 1.5}',
    '{"seats": "1"}',
    '{"seats": [1]}',
    '{"seats": {}}',
    '{"Seats": 1}',
    '{"a b": 1}',
    `{"${'a'.repeat(64)}": 1}`,
    JSON.stringify(Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${String(i)}`, i]))),
  ])('refuses the limits %s', async (limits) => {
    await expect(insert('sample', limits)).rejects.toMatchObject({
      constraint: 'entitlement_limits_check',
    });
  });

  it('refuses a second period of one module, so that none can overlap', async () => {
    await insert('sample');
    await expect(insert('sample')).rejects.toMatchObject({
      constraint: 'entitlement_module_key',
    });
    await expect(insert('other')).resolves.toBeUndefined();
  });

  it.each([
    ['valid_from', '-infinity'],
    ['valid_to', 'infinity'],
  ])('refuses %s = %s', async (column, value) => {
    await insert('sample');
    await expect(
      superuser.query(`UPDATE app.entitlement SET ${column} = $1 WHERE tenant_id = $2`, [
        value,
        tenantId,
      ]),
    ).rejects.toMatchObject({ constraint: 'entitlement_finite_check' });
  });

  it('refuses a row of a core module, and an empty period', async () => {
    await expect(insert('platform')).rejects.toMatchObject({
      constraint: 'entitlement_module_fkey',
    });
    await expect(insert('sample', '{}', FROM.toISOString())).rejects.toMatchObject({
      constraint: 'entitlement_period_check',
    });
  });
});

describe('the application', () => {
  /** Raw statements as `app_runtime`, of its own tenant. */
  const insert = (tail = sql``) =>
    sql`INSERT INTO app.entitlement (tenant_id, id, module_key, valid_from)
        VALUES (${tenantId}, ${newId()}, 'sample', now()) ${tail}`;

  it.each<[string, () => RawBuilder<unknown>]>([
    ['an insert', () => insert()],
    ['an insert that would do nothing', () => insert(sql`ON CONFLICT DO NOTHING`)],
    [
      'an upsert',
      () => insert(sql`ON CONFLICT (tenant_id, module_key) DO UPDATE SET valid_to = NULL`),
    ],
    ['an update of the period', () => sql`UPDATE app.entitlement SET valid_to = NULL`],
    ['an update of the limits', () => sql`UPDATE app.entitlement SET limits = '{}'`],
    ['a lock of the row', () => sql`SELECT id FROM app.entitlement FOR UPDATE`],
  ])('may not write a licence: %s is refused', async (_, statement) => {
    await grant();
    const rows = async () =>
      (
        await superuser.query<Record<string, unknown>>(
          'SELECT xmin::text, * FROM app.entitlement ORDER BY id',
        )
      ).rows;
    const before = await rows();
    await expect(inTenant((tx) => statement().execute(tx))).rejects.toMatchObject({
      code: '42501',
    });
    expect(await rows()).toEqual(before);
  });

  it('may not add an event in the name of the operator', async () => {
    const event = (name: string) => {
      const ctx = issueTenantContext(db, {
        tenantId,
        actor: { type: 'system', name },
        requestId: newId(),
      });
      return db.withTenantTx(ctx, (tx) =>
        recordAudit(tx, ctx, {
          actionKey: 'platform.entitlement.set',
          actionVersion: 1,
          resourceType: 'entitlement',
          outcome: 'succeeded',
        }),
      );
    };
    await expect(event('operator')).rejects.toMatchObject({ code: '42501' });
    expect(await events()).toEqual([]);
    await event('seed');
    expect(await events()).toHaveLength(1);
  });

  it('reads the licence of its tenant', async () => {
    await grant();
    const found = await inTenant((tx) => sql`SELECT module_key FROM app.entitlement`.execute(tx));
    expect(found.rows).toEqual([{ module_key: 'sample' }]);
  });
});

describe('the operator', () => {
  let other: string;
  beforeEach(async () => {
    other = newId();
    await superuser.query(
      `INSERT INTO app.tenant (id, slug, name, locale, base_currency)
       VALUES ($1::uuid, $1::text, 'O', 'en', 'EUR')`,
      [other],
    );
  });

  const everything = async (of: string) =>
    (
      await superuser.query<Record<string, unknown>>(
        `SELECT 'row' AS what, xmin::text FROM app.entitlement WHERE tenant_id = $1
         UNION ALL SELECT 'event', id::text FROM app.audit_event WHERE tenant_id = $1
         ORDER BY 1, 2`,
        [of],
      )
    ).rows;

  it('writes the named tenant alone, and says before and after', async () => {
    await grant({ limits: { seats: 1 } }, other);
    const theirs = await everything(other);
    expect(await operate({ limits: { seats: 2 } })).toMatchObject({
      before: null,
      after: { limits: { seats: 2 }, version: 1 },
    });
    expect(await operate({ limits: { seats: 3 }, expectedVersion: 1 })).toMatchObject({
      before: { limits: { seats: 2 }, version: 1 },
      after: { limits: { seats: 3 }, version: 2 },
    });
    expect(await everything(other)).toEqual(theirs);
  });

  it('is named in the audit', async () => {
    await grant();
    const { rows } = await superuser.query(
      'SELECT actor_type, actor_id, resource_type FROM app.audit_event WHERE tenant_id = $1',
      [tenantId],
    );
    expect(rows).toEqual([
      { actor_type: 'system', actor_id: 'system:operator', resource_type: 'entitlement' },
    ]);
  });

  it('takes no limit that it would not store', async () => {
    const limits = JSON.parse('{"seats": 1, "__proto__": 2}') as Record<string, number>;
    await expect(operate({ limits })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      params: { fields: 'limits' },
    });
    expect(await everything(tenantId)).toEqual([]);
  });

  it('says what is there where the version is another', async () => {
    await grant({ limits: { seats: 4 } });
    await expect(operate({ expectedVersion: 7 })).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      current: { limits: { seats: 4 }, version: 1 },
    });
  });

  it('refuses a tenant that does not exist', async () => {
    await expect(operate({}, newId())).rejects.toMatchObject({
      code: 'NOT_FOUND',
      params: { field: 'tenant' },
    });
  });

  it('changes a row once where two have seen the same version', async () => {
    await grant();
    const results = await Promise.allSettled([
      grant({ limits: { seats: 1 }, expectedVersion: 1 }),
      grant({ limits: { seats: 2 }, expectedVersion: 1 }),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((one) => one.status === 'rejected')).toMatchObject({
      reason: { code: 'VERSION_CONFLICT' },
    });
    expect(await events()).toHaveLength(2);
  });

  it.each(['app.audit_event', 'app.entitlement'])(
    'writes neither row nor event where the write to %s fails',
    async (table) => {
      await superuser.query(
        `CREATE FUNCTION public.fail() RETURNS trigger LANGUAGE plpgsql
           AS $$BEGIN RAISE EXCEPTION 'failed on purpose'; END$$;
         GRANT EXECUTE ON FUNCTION public.fail() TO app_owner;
         CREATE TRIGGER fail BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION public.fail()`,
      );
      try {
        await expect(grant()).rejects.toThrow('failed on purpose');
        expect(await everything(tenantId)).toEqual([]);
      } finally {
        await superuser.query(`DROP FUNCTION public.fail() CASCADE`);
      }
      await grant();
      expect(await everything(tenantId)).toHaveLength(2);
    },
  );

  /** The owner's own statements, in a transaction that says what it is for. */
  const held = <T>(actorId: string | null, work: (owner: OperatorQueries) => Promise<T>) =>
    ownerTransaction(scratch, { tenantId, actorId }, work);
  const seen = (owner: OperatorQueries) =>
    owner.query('SELECT tenant_id FROM app.entitlement').then(({ rows }) => rows);

  it('reaches, with its transaction, the one tenant that it names', async () => {
    await grant();
    await grant({}, other);
    expect(await held('system:operator', seen)).toEqual([{ tenant_id: tenantId }]);
    const theirs = await everything(other);
    const changed = await held('system:operator', (owner) =>
      owner.query('UPDATE app.entitlement SET valid_to = NULL WHERE tenant_id = $1 RETURNING id', [
        other,
      ]),
    );
    expect(changed.rows).toEqual([]);
    await expect(
      held('system:operator', (owner) =>
        owner.query(
          `INSERT INTO app.entitlement (tenant_id, id, module_key, valid_from)
           VALUES ($1, $2, 'other', now())`,
          [other, newId()],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    expect(await everything(other)).toEqual(theirs);
  });

  it.each([null, 'system:someone', ''])(
    'is the only work of the owner that sees a row: none for the actor %s',
    async (actor) => {
      await grant();
      expect(await held(actor, seen)).toEqual([]);
    },
  );

  it('adds events in its own name alone, and reads and removes nothing', async () => {
    await grant();
    const event = (of: string) => (owner: OperatorQueries) =>
      owner.query(
        `INSERT INTO app.audit_event
           (tenant_id, id, actor_type, action_key, action_version, resource_type, outcome, request_id)
         VALUES ($1, $2, 'system', 'a.b', 1, 'entitlement', 'succeeded', $2)`,
        [of, newId()],
      );
    await expect(held('system:operator', event(tenantId))).resolves.toBeDefined();
    await expect(held('system:someone', event(tenantId))).rejects.toMatchObject({ code: '42501' });
    await expect(held('system:operator', event(other))).rejects.toMatchObject({ code: '42501' });
    for (const statement of [
      'SELECT * FROM app.audit_event',
      'DELETE FROM app.entitlement RETURNING id',
    ]) {
      const { rows } = await held('system:operator', (owner) => owner.query(statement));
      expect(rows).toEqual([]);
    }
  });
});
