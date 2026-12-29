/**
 * The pre-login role against the real tables: through `createAuthDb`, and by the database alone on
 * raw connections. What the two kinds of `Db` share is tested in tenant-tx.db.test.ts; here one case
 * of each shows that this one has it too.
 */
import { newId, type UserId } from '@aibos/contracts';
import { sql } from 'kysely';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createAuthDb,
  createDb,
  DbCheckError,
  type AuthDb,
  type AuthTx,
} from '../src/bootstrap/index.ts';
import {
  NestedTenantTxError,
  TenantContextError,
  TenantTxAbortedError,
  TenantTxClosedError,
  TenantTxRefusedError,
  type Db,
  type TenantTx,
} from '../src/index.ts';
import { TENANT_OPENER, USER_OPENER } from '../src/role-assert.ts';
import type { ScratchDb } from '../src/test-support/index.ts';
import { configFor, contextOf, createRealDatabase, newUserId, openAuthDb, openDb } from './gate.ts';

let scratch: ScratchDb;
let superuser: pg.Client;
let auth: AuthDb;
let single: AuthDb;
let db: Db;

/** Two tenants; `both` is in each, `onlyB` in the second, `alone` in none. */
const [a, b] = [newId(), newId()] as [string, string];
const [both, onlyB, alone] = [newUserId(), newUserId(), newUserId()];

beforeAll(async () => {
  scratch = await createRealDatabase();
  superuser = await scratch.connect('superuser');
  for (const [id, slug] of [
    [a, 'first'],
    [b, 'second'],
  ]) {
    const text = `INSERT INTO app.tenant (id, slug, name, locale, base_currency)
                  VALUES ($1, $2, $2, 'tr', 'TRY')`;
    await superuser.query(text, [id, slug]);
  }
  for (const id of [both, onlyB, alone]) {
    const text = 'INSERT INTO app.app_user (id, email, display_name) VALUES ($1, $2, $2)';
    await superuser.query(text, [id, `${id}@example.test`]);
  }
  for (const [tenant, user] of [
    [a, both],
    [b, both],
    [b, onlyB],
  ]) {
    const text = `INSERT INTO app.membership (tenant_id, id, user_id, type)
                  VALUES ($1, $2, $3, 'internal')`;
    await superuser.query(text, [tenant, newId(), user]);
  }
  auth = await openAuthDb(scratch);
  single = await openAuthDb(scratch, { poolSize: 1, via: 'direct' });
  db = await openDb(scratch);
});

afterAll(async () => {
  await Promise.all([auth.close(), single.close(), db.close(), superuser.end()]);
  await scratch.drop();
});

interface Seen {
  pid: number;
  person: string;
  path: string;
  users: string[];
  members: string[];
  tenants: string[];
}

const LOOK = `SELECT pg_backend_pid() AS pid,
  coalesce(current_setting('app.user_id', true), '') AS person,
  current_setting('search_path') AS path,
  ARRAY(SELECT id::text FROM app.app_user ORDER BY id) AS users,
  ARRAY(SELECT user_id || ' in ' || tenant_id FROM app.membership ORDER BY tenant_id) AS members,
  ARRAY(SELECT id::text FROM app.tenant ORDER BY id) AS tenants`;

/** Without a condition: only the policies limit it. */
async function look(tx: AuthTx): Promise<Seen> {
  const { rows } = await sql<Seen>(Object.assign([LOOK], { raw: [LOOK] })).execute(tx);
  return rows[0] as Seen;
}

const PATH = 'pg_catalog, app, auth, pg_temp';
const EVERYONE = [both, onlyB, alone].sort();
const expected = (person: UserId | '', tenants: string[]) => ({
  person,
  path: PATH,
  users: EVERYONE,
  members: tenants.map((tenant) => `${person} in ${tenant}`),
  tenants,
});

describe.each(['direct', 'pooler'] as const)('what a transaction sees: %s', (via) => {
  let own: AuthDb;
  beforeAll(async () => {
    own = await openAuthDb(scratch, { via });
  });
  afterAll(async () => {
    await own.close();
  });

  it.each<[string, UserId, string[]]>([
    ['a person in both tenants', both, [a, b].sort()],
    ['a person in one', onlyB, [b]],
    ['a person in none', alone, []],
    ['a person that does not exist', newUserId(), []],
  ])('of %s: their own memberships and tenants', async (_, person, tenants) => {
    expect(await own.withUserTx(person, look)).toMatchObject(expected(person, tenants));
  });

  it('of nobody: people, no membership and no tenant', async () => {
    expect(await own.withAuthTx(look)).toMatchObject(expected('', []));
  });
});

describe('the person', () => {
  it.each([undefined, null, '', 'x', 7, newId().toUpperCase(), `${newId()}' OR true`, {}])(
    'is refused before a connection is taken: %j',
    async (wrong) => {
      const fn = vi.fn(() => Promise.resolve());
      const closed = await openAuthDb(scratch);
      await closed.close();
      // A closed pool would say so if it were asked.
      const error: unknown = await closed.withUserTx(wrong as UserId, fn).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TenantContextError);
      expect((error as Error).message).toBe('Not a user id');
      expect(fn).not.toHaveBeenCalled();
    },
  );

  it('does not outlive the transaction on one server connection behind the pooler', async () => {
    class Abort extends Error {}
    const dbs = [await openAuthDb(scratch), await openAuthDb(scratch)] as const;
    const plain = await scratch.connect('app_auth', 'pooler');
    try {
      for (const end of ['commit', 'exception', 'sql-error'] as const) {
        const take = async (through: AuthDb, person: UserId | undefined) => {
          let seen: Seen | undefined;
          const fn = async (tx: AuthTx) => {
            seen = await look(tx);
            if (end === 'exception') throw new Abort();
            if (end === 'sql-error') await sql`SELECT 1 / 0`.execute(tx);
          };
          const call = person ? through.withUserTx(person, fn) : through.withAuthTx(fn);
          if (end === 'commit') await call;
          else await expect(call).rejects.toThrow();
          return seen as unknown as Seen;
        };
        let shared: number | undefined;
        for (let round = 0; round < 50 && shared === undefined; round++) {
          const first = await take(dbs[0], both);
          const second = await take(dbs[1], onlyB);
          const nobody = await take(dbs[0], undefined);
          const raw = (await plain.query<Seen>(LOOK)).rows[0] as Seen;
          expect(first).toMatchObject(expected(both, [a, b].sort()));
          expect(second).toMatchObject(expected(onlyB, [b]));
          expect(nobody).toMatchObject(expected('', []));
          expect(raw).toMatchObject({ person: '', members: [], tenants: [] });
          const pids = new Set([first, second, nobody, raw].map(({ pid }) => pid));
          if (pids.size === 1) [shared] = pids;
        }
        console.log(`${end}: backend ${String(shared)} served two people, nobody and a raw client`);
        expect(shared).toBeGreaterThan(0);
      }
    } finally {
      await Promise.all([...dbs.map((each) => each.close()), plain.end()]);
    }
  });

  // No pooler to reset the connection: only SET LOCAL ends it.
  it('does not outlive it on a plain reused connection either', async () => {
    const first = await single.withUserTx(both, look);
    const second = await single.withAuthTx(look);
    expect(second.pid).toBe(first.pid);
    expect(second).toMatchObject(expected('', []));
  });
});

const DENIED = '42501';
const REFUSED = '55000';

describe.each(['direct', 'pooler'] as const)('app_auth on a raw connection: %s', (via) => {
  let client: pg.Client;
  beforeAll(async () => {
    client = await scratch.connect('app_auth', via);
  });
  afterAll(async () => {
    await client.end();
  });
  const inTx = async (person: string | null | undefined, text: string, values: unknown[] = []) => {
    await client.query(`BEGIN; SET LOCAL search_path = ${PATH}`);
    try {
      if (person !== undefined)
        await client.query('SELECT app.open_user_transaction($1)', [person]);
      return (await client.query(text, values)).rows as unknown[];
    } finally {
      await client.query('ROLLBACK');
    }
  };
  const members = 'SELECT DISTINCT user_id::text AS u FROM app.membership';
  const SWITCH = `SELECT set_config('app.user_id', '${onlyB}', true)`;
  const REOPEN = `SELECT app.open_user_transaction('${onlyB}')`;

  it('reads the memberships of the person it opened for: the control', async () => {
    expect(await inTx(both, members)).toEqual([{ u: both }]);
    expect(await inTx(undefined, members)).toEqual([]);
  });

  it.each<[string, string, string]>([
    ['set_config', SWITCH, DENIED],
    ['set_config of the path', `SELECT set_config('search_path', 'public', true)`, DENIED],
    ['a second opening', REOPEN, REFUSED],
    ['the same opening again', `SELECT app.open_user_transaction('${both}')`, REFUSED],
    ['the opener of the tenants', `SELECT app.open_tenant_transaction('${b}', 'x')`, DENIED],
    ['pg_settings', `UPDATE pg_settings SET setting = 'off' WHERE name = 'row_security'`, DENIED],
    ...[SWITCH, REOPEN].flatMap((query): [string, string, string][] => {
      const text = `'${query.replaceAll("'", "''")}'`;
      return [
        [`query_to_xml: ${query}`, `SELECT query_to_xml(${text}, true, false, '')`, DENIED],
        [`ts_stat: ${query}`, `SELECT * FROM ts_stat(${text})`, DENIED],
        [`ts_rewrite: ${query}`, `SELECT ts_rewrite('a'::tsquery, ${text}::text)`, DENIED],
      ];
    }),
    ['another role', 'SET ROLE app_runtime', DENIED],
    ['the owner', 'SET ROLE app_owner', DENIED],
    ['another session user', 'SET SESSION AUTHORIZATION app_runtime', DENIED],
    [
      'an own membership',
      `INSERT INTO app.membership (tenant_id, id, user_id, type)
       VALUES ('${b}', '${newId()}', '${alone}', 'internal')`,
      DENIED,
    ],
    ['a changed membership', `UPDATE app.membership SET status = 'inactive'`, DENIED],
    ['a deleted membership', 'DELETE FROM app.membership', DENIED],
    ['a locked membership', 'SELECT FROM app.membership FOR UPDATE', DENIED],
    ['a truncated table', 'TRUNCATE app.membership', DENIED],
    ['a new tenant', `INSERT INTO app.tenant (id, slug) VALUES ('${newId()}', 'x')`, DENIED],
    ['a changed tenant', `UPDATE app.tenant SET status = 'active'`, DENIED],
    ['a tenant column it was not given', 'SELECT base_currency FROM app.tenant', DENIED],
    ['a whole tenant', 'SELECT * FROM app.tenant', DENIED],
    ['a deleted person', 'DELETE FROM app.app_user', DENIED],
    ['another table', 'SELECT * FROM app.leak_sample', DENIED],
    ['the journal', 'SELECT * FROM migrations.file_hash', DENIED],
  ])('is refused %s', async (_, text, code) => {
    await expect(inTx(both, text)).rejects.toMatchObject({ code });
  });

  it('does not open for nobody, for no UUID, or where a person is already set', async () => {
    await expect(inTx(null, 'SELECT 1')).rejects.toMatchObject({ code: '22004' });
    await expect(inTx('not-a-uuid', 'SELECT 1')).rejects.toMatchObject({ code: '22P02' });
    await client.query(`BEGIN; SET LOCAL app.user_id = '${onlyB}'`);
    const text = 'SELECT app.open_user_transaction($1)';
    await expect(client.query(text, [both])).rejects.toMatchObject({ code: REFUSED });
    await client.query('ROLLBACK');
  });
});

describe('the opener of the pre-login role', () => {
  it('is executable by app_auth alone, beside its owner', async () => {
    const { rows } = await superuser.query(
      `SELECT r.rolname::text AS role FROM pg_roles r
       WHERE has_function_privilege(r.oid, $1, 'EXECUTE') AND NOT r.rolsuper ORDER BY 1`,
      [USER_OPENER],
    );
    expect(rows).toEqual([{ role: 'app_auth' }, { role: 'app_owner' }]);
    const runtime = await scratch.connect('app_runtime');
    const text = `SELECT app.open_user_transaction('${both}')`;
    await expect(runtime.query(text)).rejects.toMatchObject({ code: DENIED });
    await runtime.end();
  });
});

describe('the two kinds of Db', () => {
  const inner = vi.fn(() => Promise.resolve());

  it.each<[string, () => Promise<unknown>]>([
    [
      'a tenant in a person',
      () => auth.withUserTx(both, () => db.withTenantTx(contextOf(db), inner)),
    ],
    ['a tenant in nobody', () => auth.withAuthTx(() => db.withTenantTx(contextOf(db), inner))],
    [
      'a person in a tenant',
      () => db.withTenantTx(contextOf(db), () => auth.withUserTx(both, inner)),
    ],
    ['nobody in a tenant', () => db.withTenantTx(contextOf(db), () => auth.withAuthTx(inner))],
    ['a person in nobody', () => auth.withAuthTx(() => auth.withUserTx(both, inner))],
    ['nobody in a person', () => auth.withUserTx(both, () => single.withAuthTx(inner))],
  ])('never nest: %s', async (_, call) => {
    await expect(call()).rejects.toThrow(NestedTenantTxError);
    expect(inner).not.toHaveBeenCalled();
  });

  it('run one after the other', async () => {
    const { tenants } = await auth.withUserTx(onlyB, look);
    const [tenantId = ''] = tenants;
    const seen = await db.withTenantTx(contextOf(db, tenantId), (tx) =>
      sql<{ id: string }>`SELECT id FROM app.tenant`.execute(tx).then(({ rows }) => rows),
    );
    expect(seen).toEqual([{ id: b }]);
  });

  // Checked by `tsc`.
  it('give handles that do not pass for each other', () => {
    const service = (tx: TenantTx) => tx.isTransaction;
    const lookup = (tx: AuthTx) => tx.isTransaction;
    const typed = (tenant: TenantTx, person: AuthTx) => {
      // @ts-expect-error a service of a tenant is not for the pre-login role
      service(person);
      // @ts-expect-error nor the other way round
      lookup(tenant);
    };
    expect(typeof typed).toBe('function');
  });
});

describe('the shared rules', () => {
  const code = () => `${newId()}@example.test`;
  const add = (tx: AuthTx, email: string) =>
    sql`INSERT INTO app.app_user (id, email, display_name) VALUES (${newId()}, ${email}, 'x')`.execute(
      tx,
    );
  const stored = async (email: string) =>
    (await superuser.query('SELECT FROM app.app_user WHERE email = $1', [email])).rowCount;

  it('commit what resolves and roll back what rejects', async () => {
    const [kept, lost] = [code(), code()];
    await auth.withAuthTx((tx) => add(tx, kept));
    expect(await stored(kept)).toBe(1);
    const call = auth.withAuthTx(async (tx) => {
      await add(tx, lost);
      throw new Error('of the callback');
    });
    await expect(call).rejects.toThrow('of the callback');
    expect(await stored(lost)).toBe(0);
    await superuser.query('DELETE FROM app.app_user WHERE email = $1', [kept]);
  });

  it('commit nothing when a failure is hidden or a query not awaited', async () => {
    const email = code();
    const hidden = auth.withUserTx(both, async (tx) => {
      await add(tx, email);
      await sql`SELECT 1 / 0`.execute(tx).catch(() => undefined);
    });
    await expect(hidden).rejects.toThrow(TenantTxAbortedError);
    const forgotten = auth.withUserTx(both, async (tx) => {
      await add(tx, email);
      void sql`SELECT pg_sleep(0.05)`.execute(tx);
    });
    await expect(forgotten).rejects.toThrow(TenantTxClosedError);
    expect(await stored(email)).toBe(0);
  });

  it.each([
    'COMMIT',
    'SET ROLE app_runtime',
    `SET LOCAL app.user_id = 'x'`,
    `SELECT set_config('app.user_id', 'x', true)`,
    `SELECT app.open_user_transaction('${onlyB}')`,
    `SELECT app.open_tenant_transaction('${b}', 'x')`,
    'TRUNCATE app.app_user',
    'COPY app.app_user TO STDOUT',
  ])('refuse to send %j', async (text) => {
    await auth.withUserTx(both, async (tx) => {
      const query = sql(Object.assign([text], { raw: [text] })).execute(tx);
      await expect(query).rejects.toThrow(TenantTxRefusedError);
      expect((await look(tx)).person).toBe(both);
    });
  });

  it('close the handle, limit the time and refuse to close from within', async () => {
    let kept: AuthTx | undefined;
    await auth.withAuthTx(async (tx) => {
      kept = tx;
      await expect(auth.close()).rejects.toThrow(TenantTxRefusedError);
    });
    await expect(look(kept as AuthTx)).rejects.toThrow(TenantTxClosedError);
    const limited = await openAuthDb(scratch, { statementTimeoutMs: 100 });
    try {
      const slow = limited.withAuthTx((tx) => sql`SELECT pg_sleep(30)`.execute(tx));
      await expect(slow).rejects.toThrow(TenantTxAbortedError);
      const { rows } = await limited.withAuthTx((tx) =>
        sql`SELECT current_setting('statement_timeout') AS s,
                   current_setting('idle_in_transaction_session_timeout') AS i,
                   current_setting('transaction_timeout') AS t`.execute(tx),
      );
      expect(rows).toEqual([{ s: '100ms', i: '5s', t: '1min' }]);
    } finally {
      await limited.close();
    }
  });
});

describe('start-up', () => {
  const refused = async (open: Promise<{ close(): Promise<void> }>): Promise<DbCheckError> => {
    const error: unknown = await open.then(
      (opened) => opened.close(),
      (reason: unknown) => reason,
    );
    if (!(error instanceof DbCheckError)) throw new Error('not refused', { cause: error });
    return error;
  };

  it('has both pools in one process, each with the secret of its own role', async () => {
    const [tenants, people] = await Promise.all([
      createDb(configFor(scratch.name)),
      createAuthDb(configFor(scratch.name, { role: 'app_auth' })),
    ]);
    await Promise.all([tenants.close(), people.close()]);
    const { password } = configFor(scratch.name);
    const mixed = createAuthDb({ ...configFor(scratch.name, { role: 'app_auth' }), password });
    expect((await refused(mixed)).check).toBe('connection');
  });

  it.each(['direct', 'pooler'] as const)('refuses one role for both: %s', async (via) => {
    const asRuntime = await refused(createAuthDb(configFor(scratch.name, { via })));
    expect(asRuntime.check).toBe('role');
    expect(asRuntime.message).toContain(`application-function [${TENANT_OPENER}]`);
    expect(asRuntime.message).toContain(`missing-function [${USER_OPENER}]`);
    const asAuth = await refused(createDb(configFor(scratch.name, { role: 'app_auth', via })));
    expect(asAuth.message).toContain(`application-function [${USER_OPENER}]`);
    expect(asAuth.message).toContain(`missing-function [${TENANT_OPENER}]`);
  });

  it.each(['app_owner', 'superuser'] as const)('is refused as %s', async (role) => {
    const config = configFor(scratch.name, { role, via: 'direct' });
    expect((await refused(createAuthDb(config))).check).toBe('role');
  });

  it('writes nothing', async () => {
    const count = async () => {
      const text = `SELECT (SELECT count(*) FROM app.app_user) AS users,
        (SELECT count(*) FROM app.membership) AS members, (SELECT count(*) FROM app.tenant) AS tenants`;
      return (await superuser.query<Record<string, string>>(text)).rows;
    };
    const before = await count();
    await (await openAuthDb(scratch)).close();
    expect(await count()).toEqual(before);
  });

  it.each([
    ['sets nothing', 'BEGIN END'],
    [
      'names another person',
      `BEGIN PERFORM pg_catalog.set_config('app.user_id', '${newId()}', true); END`,
    ],
  ])('is refused, and so is every call, with an opener that %s', async (_, body) => {
    const drifted = await createRealDatabase();
    const owner = await drifted.connect('app_owner');
    const people = await openAuthDb(drifted, { via: 'direct', poolSize: 1 });
    try {
      const { pid } = await people.withAuthTx(look);
      const { rows } = await owner.query<{ definition: string }>(
        'SELECT pg_get_functiondef($1::regprocedure) AS definition',
        [USER_OPENER],
      );
      await owner.query(`CREATE OR REPLACE FUNCTION app.open_user_transaction(user_id uuid)
        RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$${body}$$`);
      const fn = vi.fn(() => Promise.resolve());
      const call = people.withUserTx(both, fn);
      await expect(call).rejects.toMatchObject({ name: 'DbCheckError', check: 'opener' });
      expect(fn).not.toHaveBeenCalled();
      expect((await refused(openAuthDb(drifted))).check).toBe('opener');
      await owner.query(rows[0]?.definition ?? '');
      // The connection that lied was destroyed.
      expect((await people.withUserTx(both, look)).pid).not.toBe(pid);
    } finally {
      await Promise.all([people.close(), owner.end()]);
      await drifted.drop();
    }
  });

  it('checks the role again after the interval', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const drifted = await createRealDatabase();
    const owner = await drifted.connect('app_owner');
    const people = await openAuthDb(drifted, { via: 'direct', poolSize: 1 });
    try {
      await owner.query(`GRANT EXECUTE ON FUNCTION ${TENANT_OPENER} TO app_auth`);
      await people.withAuthTx(look);
      vi.advanceTimersByTime(60_000);
      await expect(people.withAuthTx(look)).rejects.toMatchObject({ check: 'role' });
      await owner.query(`REVOKE EXECUTE ON FUNCTION ${TENANT_OPENER} FROM app_auth`);
      await people.withAuthTx(look);
    } finally {
      vi.useRealTimers();
      await Promise.all([people.close(), owner.end()]);
      await drifted.drop();
    }
  });
});
