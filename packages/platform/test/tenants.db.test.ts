/** Creating and reading a tenant, against the real tables. */
import { recordPlatformAudit, type PlatformAuditEntry, type PlatformAuditPort } from '@aibos/audit';
import { Secret } from '@aibos/config';
import { newId } from '@aibos/contracts';
import { TenantTxAbortedError, TenantTxOutcomeUnknownError, type Db } from '@aibos/db';
import {
  createAuthDb,
  createDb,
  DbCheckError,
  issueTenantContext,
  type AuthDb,
} from '@aibos/db/bootstrap';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getCurrentTenant, provisionTenant, type NewTenant } from '../src/index.ts';

let scratch: ScratchDb;
let superuser: Awaited<ReturnType<ScratchDb['connect']>>;
let db: Db;
let auth: AuthDb;

const record = (entry: PlatformAuditEntry) =>
  auth.withAuthTx((tx) => recordPlatformAudit(tx, entry));
const lost: unknown[] = [];
const audit: PlatformAuditPort = { record, lost: (error) => lost.push(error) };

beforeAll(async () => {
  scratch = await createScratchDatabase({
    // Provisioning writes the preset roles, whose tables stand on those of the other three.
    migrationRoots: ['platform', 'audit', 'organization', 'identity', 'authz'].map((name) =>
      resolve(repositoryRoot, `packages/${name}/migrations`),
    ),
  });
  superuser = await scratch.connect('superuser');
  const configFor = (role: 'app_runtime' | 'app_auth') => {
    const target = { role, database: scratch.name, via: 'pooler' } as const;
    const { host = '', port = 0, user = '', password } = localConnection(target);
    const secret = new Secret(password as string);
    return { host, port, user, database: scratch.name, password: secret, poolSize: 2 };
  };
  db = await createDb(configFor('app_runtime'));
  auth = await createAuthDb(configFor('app_auth'));
});

afterAll(async () => {
  await Promise.all([db.close(), auth.close(), superuser.end()]);
  await scratch.drop();
});

const input = (change: Partial<NewTenant> = {}): NewTenant => ({
  slug: `t-${newId()}`,
  name: 'Örnek Işık A.Ş.',
  locale: 'tr',
  baseCurrency: 'TRY',
  ...change,
});
const contextOf = (tenantId: string) =>
  issueTenantContext(db, {
    tenantId,
    actor: { type: 'system', name: 'test' },
    requestId: newId(),
  });
const all = async () =>
  (await superuser.query<Record<string, unknown>>('SELECT * FROM app.tenant ORDER BY id')).rows;

describe('provisionTenant', () => {
  it('creates an active tenant that its own transactions see, and no other', async () => {
    const values = input();
    const tenant = await provisionTenant(db, audit, values);
    expect(tenant).toEqual({ ...values, id: tenant.id, status: 'active', version: 1 });
    await provisionTenant(db, audit, input());
    expect(await db.withTenantTx(contextOf(tenant.id), getCurrentTenant)).toEqual(tenant);
  });

  it('is a CONFLICT for a slug that is taken, and leaves nothing half-written', async () => {
    const values = input();
    await provisionTenant(db, audit, values);
    const before = await all();
    const second = provisionTenant(db, audit, { ...values, name: 'Other' });
    await expect(second).rejects.toMatchObject({ code: 'CONFLICT', params: { field: 'slug' } });
    expect(await all()).toEqual(before);
    // At the same moment too: exactly one.
    const { slug } = input();
    const results = await Promise.allSettled(
      [1, 2, 3].map(() => provisionTenant(db, audit, input({ slug }))),
    );
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(await all()).toHaveLength(before.length + 1);
  });

  it.each<[string, Partial<Record<keyof NewTenant, unknown>>]>([
    ['slug', { slug: 'Büyük' }],
    ['slug', { slug: '-a' }],
    ['slug', { slug: 'a--b' }],
    ['slug', { slug: 'a\n' }],
    ['slug', { slug: 'a'.repeat(64) }],
    ['name', { name: '  ' }],
    ['locale', { locale: 'de' }],
    ['baseCurrency', { baseCurrency: 'try' }],
  ])('refuses a wrong %s: %j', async (field, change) => {
    const before = await all();
    const call = provisionTenant(db, audit, { ...input(), ...change } as NewTenant);
    await expect(call).rejects.toMatchObject({ code: 'VALIDATION_FAILED', params: { field } });
    expect(await all()).toEqual(before);
  });
});

describe('the audit of provisionTenant', () => {
  type Row = Record<'outcome' | 'reason_code' | 'request_id' | 'event_key', string | null>;
  /** The platform events since `work` began, in order. */
  async function eventsOf<T>(work: () => Promise<T>) {
    const ids = async () =>
      (await superuser.query<{ id: string }>('SELECT id FROM app.platform_audit_event')).rows.map(
        ({ id }) => id,
      );
    const before = await ids();
    const result = await work().catch((error: unknown) => error);
    const { rows } = await superuser.query<Row>(
      `SELECT event_key, outcome, reason_code, request_id FROM app.platform_audit_event
       WHERE id <> ALL ($1::uuid[]) ORDER BY occurred_at`,
      [before],
    );
    return { result, rows };
  }
  const tenantEvents = async (requestId: string) =>
    (
      await superuser.query<Record<string, unknown>>(
        `SELECT tenant_id, actor_type, actor_id, action_key, resource_type, resource_id, outcome
         FROM app.audit_event WHERE request_id = $1 ORDER BY id`,
        [requestId],
      )
    ).rows;

  it('writes requested, then the tenant with its own event, then succeeded', async () => {
    const { result, rows } = await eventsOf(() => provisionTenant(db, audit, input()));
    const { id } = result as { id: string };
    expect(rows.map((row) => [row.event_key, row.outcome, row.reason_code])).toEqual([
      ['tenant.provisioned', 'requested', null],
      ['tenant.provisioned', 'succeeded', null],
    ]);
    const [requested, succeeded] = rows;
    expect(succeeded?.request_id).toBe(requested?.request_id);
    expect(await tenantEvents(requested?.request_id ?? '')).toEqual([
      {
        ...{ tenant_id: id, actor_type: 'system', actor_id: 'system:tenant-provisioning' },
        ...{ action_key: 'tenant.provision', resource_type: 'tenant', resource_id: id },
        outcome: 'succeeded',
      },
      // The preset roles are made with the tenant: owner, manager and member, in that order.
      ...[0, 1, 2].map(() => ({
        ...{ tenant_id: id, actor_type: 'system', actor_id: 'system:tenant-provisioning' },
        ...{ action_key: 'authz.role.create', resource_type: 'role' },
        ...{ resource_id: expect.any(String) as string, outcome: 'succeeded' },
      })),
    ]);
  });

  it('writes failed for a slug that is taken, and no event of a tenant', async () => {
    const values = input();
    await provisionTenant(db, audit, values);
    const { result, rows } = await eventsOf(() => provisionTenant(db, audit, values));
    expect(result).toMatchObject({ code: 'CONFLICT' });
    expect(rows.map((row) => [row.outcome, row.reason_code])).toEqual([
      ['requested', null],
      ['failed', 'conflict'],
    ]);
    expect(await tenantEvents(rows[0]?.request_id ?? '')).toEqual([]);
  });

  /** The outcomes written where the tenant transaction rejects with `error`, without running. */
  async function outcomesFor(error: unknown) {
    const gate = vi
      .spyOn(Object.getPrototypeOf(db) as Db, 'withTenantTx')
      .mockImplementationOnce(() => Promise.reject(error as Error));
    try {
      const { result, rows } = await eventsOf(() => provisionTenant(db, audit, input()));
      expect(result).toBe(error);
      return rows.map((row) => row.outcome);
    } finally {
      gate.mockRestore();
    }
  }

  it.each<[string, Error]>([
    ['an unknown outcome of the COMMIT', new TenantTxOutcomeUnknownError('lost')],
    ['a Node code of five letters', Object.assign(new Error('write'), { code: 'EPIPE' })],
    ['a code without a severity', Object.assign(new Error('x'), { code: '23505' })],
    ['a socket error', Object.assign(new Error('reset'), { code: 'ECONNRESET' })],
    ['anything else', new Error('unknown')],
  ])('writes no result after %s: nobody knows', async (_, error) => {
    expect(await outcomesFor(error)).toEqual(['requested']);
  });

  it.each<[string, Error]>([
    ['the gate says that nothing was committed', new TenantTxAbortedError('nothing')],
    ['no connection was to be had', new DbCheckError('connection', 'none')],
  ])('writes failed where %s', async (_, error) => {
    expect(await outcomesFor(error)).toEqual(['requested', 'failed']);
  });

  it('writes no result where the server refuses after the work was done', async () => {
    // Deferred to the COMMIT, which the server then refuses.
    await superuser.query(
      `CREATE FUNCTION app.refuse_late() RETURNS trigger LANGUAGE plpgsql AS
         'BEGIN RAISE EXCEPTION ''late'' USING ERRCODE = ''check_violation''; END';
       CREATE CONSTRAINT TRIGGER late AFTER INSERT ON app.tenant DEFERRABLE INITIALLY DEFERRED
         FOR EACH ROW WHEN (NEW.name = 'late') EXECUTE FUNCTION app.refuse_late()`,
    );
    try {
      const late = input({ name: 'late' });
      const { result, rows } = await eventsOf(() => provisionTenant(db, audit, late));
      expect(result).toMatchObject({ code: '23514', severity: 'ERROR' });
      expect(rows.map((row) => row.outcome)).toEqual(['requested']);
    } finally {
      await superuser.query('DROP FUNCTION app.refuse_late() CASCADE');
    }
  });

  it('writes failed for a real unique violation of the server', async () => {
    await superuser.query(
      `CREATE UNIQUE INDEX one_name ON app.tenant (name) WHERE name = 'only one'`,
    );
    try {
      const name = 'only one';
      await provisionTenant(db, audit, input({ name }));
      const { result, rows } = await eventsOf(() => provisionTenant(db, audit, input({ name })));
      expect(result).toMatchObject({ code: '23505', severity: 'ERROR' });
      expect(rows.map((row) => [row.outcome, row.reason_code])).toEqual([
        ['requested', null],
        ['failed', 'error'],
      ]);
    } finally {
      await superuser.query('DROP INDEX app.one_name');
    }
  });

  it('creates no tenant where requested cannot be written', async () => {
    const before = await all();
    const refusing: PlatformAuditPort = {
      record: () => Promise.reject(new Error('no platform audit')),
      lost: () => undefined,
    };
    const call = provisionTenant(db, refusing, input());
    await expect(call).rejects.toThrow('no platform audit');
    expect(await all()).toEqual(before);
  });

  it('gives the tenant that exists where only its result cannot be written', async () => {
    lost.length = 0;
    const half: PlatformAuditPort = {
      record: (entry) =>
        entry.outcome === 'requested' ? record(entry) : Promise.reject(new Error('gone')),
      lost: audit.lost,
    };
    const { result, rows } = await eventsOf(() => provisionTenant(db, half, input()));
    expect(result).toMatchObject({ status: 'active' });
    expect(rows.map((row) => row.outcome)).toEqual(['requested']);
    expect(lost).toHaveLength(1);
    // The tenant's own event says that it is there, beside those of its three preset roles.
    const written = await tenantEvents(rows[0]?.request_id ?? '');
    expect(written.map((event) => event['action_key'])).toEqual([
      'tenant.provision',
      ...Array<string>(3).fill('authz.role.create'),
    ]);
  });

  it('creates no tenant where its own event cannot be written', async () => {
    await superuser.query('REVOKE INSERT ON app.audit_event FROM app_runtime');
    try {
      const before = await all();
      const { result, rows } = await eventsOf(() => provisionTenant(db, audit, input()));
      expect(result).toMatchObject({ code: '42501' });
      expect(rows.map((row) => [row.outcome, row.reason_code])).toEqual([
        ['requested', null],
        ['failed', 'error'],
      ]);
      expect(await all()).toEqual(before);
    } finally {
      await superuser.query('GRANT INSERT ON app.audit_event TO app_runtime');
    }
  });
});

describe('getCurrentTenant', () => {
  it('is NOT_FOUND in the context of a tenant that does not exist', async () => {
    const call = db.withTenantTx(contextOf(newId()), getCurrentTenant);
    await expect(call).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('the table', () => {
  // The application checks the same; the database does not rely on it.
  it.each([
    ['slug', "'Upper'"],
    ['slug', "'a_b'"],
    ['slug', "E'a\\n'"],
    ['name', "''"],
    ['locale', "'de'"],
    ['base_currency', "'EURO'"],
    ['base_currency', "'try'"],
    ['status', "'gone'"],
    ['version', '0'],
  ])('refuses %s = %s', async (column, value) => {
    const { id } = await provisionTenant(db, audit, input());
    const text = `UPDATE app.tenant SET ${column} = ${value} WHERE id = $1`;
    await expect(superuser.query(text, [id])).rejects.toMatchObject({
      code: '23514',
      constraint: `tenant_${column}_check`,
    });
  });
});
