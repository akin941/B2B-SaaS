/**
 * The gate tested both ways on the sample schema: green as it is, red on every violation created
 * in a scratch database, naming the rule and the object.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ALLOWLIST, type AllowlistEntry, type RuleId } from '../../src/leak-gate/allowlist.ts';
import { auditCatalog, type Violation } from '../../src/leak-gate/catalog.ts';
import { migratedDatabase, sampleRoot, type Database } from './database.ts';

const TENANT = `tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid)`;
const SAMPLE = 'app.leak_sample';
const CHILD = 'app.leak_sample_child';

interface TableShape {
  columns?: string;
  key?: string;
  enable?: boolean;
  force?: boolean;
  policy?: string;
}

/** A table that follows the contract except where the shape says otherwise. */
function table(name: string, shape: TableShape = {}): string {
  const {
    columns = 'tenant_id uuid NOT NULL, id uuid NOT NULL',
    key = 'PRIMARY KEY (tenant_id, id)',
    enable = true,
    force = true,
    policy = `FOR ALL TO app_runtime USING (${TENANT}) WITH CHECK (${TENANT})`,
  } = shape;
  return [
    `CREATE TABLE ${name} (${columns}${key === '' ? '' : `, ${key}`})`,
    ...(enable ? [`ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY`] : []),
    ...(force ? [`ALTER TABLE ${name} FORCE ROW LEVEL SECURITY`] : []),
    ...(policy === '' ? [] : [`CREATE POLICY tenant_isolation ON ${name} ${policy}`]),
  ].join(';\n');
}

/** Replaces the policy of the sample table. */
const policy = (definition: string) =>
  `DROP POLICY tenant_isolation ON ${SAMPLE};
   CREATE POLICY tenant_isolation ON ${SAMPLE} ${definition}`;

const definer = (name: string, options = `SET search_path = ''`) =>
  `CREATE FUNCTION ${name}() RETURNS int LANGUAGE sql SECURITY DEFINER ${options} RETURN 1`;

const FOREIGN_SERVER = `
  CREATE FOREIGN DATA WRAPPER sample_wrapper;
  CREATE SERVER sample_server FOREIGN DATA WRAPPER sample_wrapper;
  GRANT USAGE ON FOREIGN SERVER sample_server TO app_owner`;

type Expected = [RuleId, string];

interface Red {
  name: string;
  /** Run as the bootstrap superuser first, for what app_owner cannot do. */
  superuser?: string | ((database: string) => string);
  owner?: string;
  /** Exactly these rule and object pairs, no others. */
  expected: Expected[];
}

const only = (rule: RuleId, object: string): Expected[] => [[rule, object]];

const RED: Red[] = [
  {
    name: 'a table without tenant_id',
    owner: table('app.bad', {
      columns: 'id uuid NOT NULL',
      key: 'PRIMARY KEY (id)',
      policy: '',
    }),
    expected: [
      ['policy-exact', 'app.bad'],
      ['tenant-column', 'app.bad'],
      ['tenant-index', 'app.bad'],
      ['tenant-unique', 'app.bad.bad_pkey'],
    ],
  },
  {
    name: 'a nullable tenant_id',
    owner: table('app.bad', {
      columns: 'tenant_id uuid, id uuid NOT NULL',
      key: 'UNIQUE (tenant_id, id)',
    }),
    expected: only('tenant-column', 'app.bad'),
  },
  {
    name: 'a NOT NULL on tenant_id that was never validated',
    owner: `${table('app.bad', {
      columns: 'tenant_id uuid, id uuid NOT NULL',
      key: 'UNIQUE (tenant_id, id)',
    })}; ALTER TABLE app.bad ADD CONSTRAINT late NOT NULL tenant_id NOT VALID`,
    expected: only('tenant-column', 'app.bad'),
  },
  {
    name: 'a tenant_id that is not uuid',
    owner: table('app.bad', {
      columns: 'tenant_id text NOT NULL, id uuid NOT NULL',
      policy: '',
    }),
    expected: [
      ['policy-exact', 'app.bad'],
      ['tenant-column', 'app.bad'],
    ],
  },
  {
    name: 'row-level security not enabled',
    owner: `ALTER TABLE ${SAMPLE} DISABLE ROW LEVEL SECURITY`,
    expected: only('rls-enabled', SAMPLE),
  },
  {
    name: 'row-level security not forced',
    owner: `ALTER TABLE ${SAMPLE} NO FORCE ROW LEVEL SECURITY`,
    expected: only('rls-forced', SAMPLE),
  },
  {
    name: 'no policy',
    owner: `DROP POLICY tenant_isolation ON ${SAMPLE}`,
    expected: only('policy-exact', SAMPLE),
  },
  ...[
    ['a policy USING (true)', `TO app_runtime USING (true) WITH CHECK (${TENANT})`],
    ['a policy WITH CHECK (true)', `TO app_runtime USING (${TENANT}) WITH CHECK (true)`],
    ['a policy without WITH CHECK', `TO app_runtime USING (${TENANT})`],
    ['a policy for PUBLIC', `TO PUBLIC USING (${TENANT}) WITH CHECK (${TENANT})`],
    [
      'a policy that also names app_auth',
      `TO app_runtime, app_auth USING (${TENANT}) WITH CHECK (${TENANT})`,
    ],
    ['a policy for SELECT only', `FOR SELECT TO app_runtime USING (${TENANT})`],
    [
      'a restrictive policy alone',
      `AS RESTRICTIVE TO app_runtime USING (${TENANT}) WITH CHECK (${TENANT})`,
    ],
    [
      'a policy that uses the session user instead of the setting',
      `TO app_runtime USING (tenant_id = (SELECT nullif(session_user::text, '')::uuid))
       WITH CHECK (tenant_id = (SELECT nullif(session_user::text, '')::uuid))`,
    ],
    [
      'a policy without nullif',
      `TO app_runtime USING (tenant_id = (SELECT current_setting('app.tenant_id', true)::uuid))
       WITH CHECK (${TENANT})`,
    ],
    [
      'a policy on another setting',
      `TO app_runtime USING (tenant_id = (SELECT nullif(current_setting('app.other', true), '')::uuid))
       WITH CHECK (${TENANT})`,
    ],
    [
      'a policy widened with OR',
      `TO app_runtime USING (${TENANT} OR id IS NOT NULL) WITH CHECK (${TENANT})`,
    ],
  ].map(([name = '', definition = '']) => ({
    name,
    owner: policy(definition),
    expected: only('policy-exact', SAMPLE),
  })),
  {
    name: 'a policy calling a function that imitates current_setting',
    owner: `CREATE FUNCTION app.current_setting(text, boolean) RETURNS text LANGUAGE sql
              RETURN '00000000-0000-0000-0000-000000000000';
            ${policy(`TO app_runtime
              USING (tenant_id = (SELECT nullif(app.current_setting('app.tenant_id', true), '')::uuid))
              WITH CHECK (${TENANT})`)}`,
    expected: only('policy-exact', SAMPLE),
  },
  {
    name: 'a correct policy plus an extra permissive one',
    owner: `CREATE POLICY open ON ${SAMPLE} FOR SELECT TO app_runtime USING (true)`,
    expected: only('policy-exact', SAMPLE),
  },
  {
    name: 'an extra permissive policy for another role',
    owner: `CREATE POLICY owner_reads ON ${SAMPLE} TO app_owner USING (true)`,
    expected: only('policy-exact', SAMPLE),
  },
  {
    name: 'an extra restrictive policy',
    owner: `CREATE POLICY narrow ON ${SAMPLE} AS RESTRICTIVE TO app_runtime USING (true)`,
    expected: only('policy-exact', SAMPLE),
  },
  {
    name: 'no index that starts with tenant_id',
    owner: table('app.bad', { key: 'PRIMARY KEY (id, tenant_id)' }),
    expected: only('tenant-index', 'app.bad'),
  },
  {
    name: 'only a partial index on tenant_id',
    owner: `${table('app.bad', { key: 'PRIMARY KEY (id, tenant_id)' })};
            CREATE INDEX ON app.bad (tenant_id) WHERE id IS NOT NULL`,
    expected: only('tenant-index', 'app.bad'),
  },
  {
    name: 'only an invalid index on tenant_id',
    owner: table('app.bad'),
    superuser: `UPDATE pg_catalog.pg_index SET indisvalid = false
                WHERE indexrelid = 'app.bad_pkey'::regclass`,
    expected: only('tenant-index', 'app.bad'),
  },
  {
    name: 'a single-column foreign key between tenant tables',
    owner: `ALTER TABLE ${SAMPLE} ADD CONSTRAINT by_id UNIQUE (id);
            ALTER TABLE ${CHILD} ADD CONSTRAINT single FOREIGN KEY (parent_id)
              REFERENCES ${SAMPLE} (id)`,
    expected: [
      ['composite-fk', `${CHILD}.single`],
      ['tenant-unique', `${SAMPLE}.by_id`],
    ],
  },
  {
    name: 'a composite foreign key that crosses tenant_id with another column',
    owner: `ALTER TABLE ${CHILD} ADD CONSTRAINT crossed FOREIGN KEY (parent_id, tenant_id)
              REFERENCES ${SAMPLE} (tenant_id, id)`,
    expected: only('composite-fk', `${CHILD}.crossed`),
  },
  {
    name: 'a composite foreign key that is not enforced',
    owner: `ALTER TABLE ${CHILD} ADD CONSTRAINT unenforced FOREIGN KEY (tenant_id, parent_id)
              REFERENCES ${SAMPLE} (tenant_id, id) NOT ENFORCED`,
    expected: only('composite-fk', `${CHILD}.unenforced`),
  },
  {
    name: 'a unique constraint without tenant_id',
    owner: `ALTER TABLE ${SAMPLE} ADD CONSTRAINT global_code UNIQUE (code)`,
    expected: only('tenant-unique', `${SAMPLE}.global_code`),
  },
  {
    name: 'a unique expression index without tenant_id',
    owner: `CREATE UNIQUE INDEX lower_code ON ${SAMPLE} (lower(code))`,
    expected: only('tenant-unique', `${SAMPLE}.lower_code`),
  },
  {
    name: 'a unique index that only INCLUDEs tenant_id',
    owner: `CREATE UNIQUE INDEX covering ON ${SAMPLE} (code) INCLUDE (tenant_id)`,
    expected: only('tenant-unique', `${SAMPLE}.covering`),
  },
  {
    name: 'a view without security_invoker',
    owner: `CREATE VIEW app.peek AS SELECT * FROM ${SAMPLE}`,
    expected: only('view-invoker', 'app.peek'),
  },
  {
    name: 'a view with security_invoker switched off',
    owner: `CREATE VIEW app.peek WITH (security_invoker = false) AS SELECT * FROM ${SAMPLE}`,
    expected: only('view-invoker', 'app.peek'),
  },
  {
    name: 'a view in another schema',
    owner: `CREATE SCHEMA side; CREATE VIEW side.peek AS SELECT * FROM ${SAMPLE}`,
    expected: [
      ['unknown-schema', 'side'],
      ['view-invoker', 'side.peek'],
    ],
  },
  {
    name: 'a materialized view',
    owner: `CREATE MATERIALIZED VIEW app.cache AS SELECT * FROM ${SAMPLE}`,
    expected: only('view-invoker', 'app.cache'),
  },
  {
    name: 'a foreign table',
    superuser: FOREIGN_SERVER,
    owner: `CREATE FOREIGN TABLE app.remote (tenant_id uuid) SERVER sample_server`,
    expected: only('view-invoker', 'app.remote'),
  },
  {
    name: 'a SECURITY DEFINER function',
    owner: definer('app.escalate'),
    expected: only('definer-function', 'app.escalate()'),
  },
  {
    name: 'a trigger on a tenant table',
    owner: `CREATE FUNCTION app.copy_row() RETURNS trigger LANGUAGE plpgsql
              AS 'BEGIN RETURN NEW; END';
            CREATE TRIGGER copy AFTER INSERT ON ${SAMPLE}
              FOR EACH ROW EXECUTE FUNCTION app.copy_row()`,
    expected: only('table-trigger', `${SAMPLE}.copy`),
  },
  {
    name: 'a rule on a tenant table',
    owner: `CREATE RULE also AS ON INSERT TO ${SAMPLE} DO ALSO NOTHING`,
    expected: only('table-rule', `${SAMPLE}.also`),
  },
  {
    name: 'a table owned by another role',
    superuser: `ALTER TABLE ${CHILD} OWNER TO postgres`,
    expected: only('owner', CHILD),
  },
  {
    name: 'a function owned by another role',
    superuser: `CREATE FUNCTION app.theirs() RETURNS int LANGUAGE sql RETURN 1;
                REVOKE EXECUTE ON FUNCTION app.theirs() FROM PUBLIC`,
    expected: only('owner', 'app.theirs()'),
  },
  {
    name: 'a schema owned by another role',
    superuser: 'ALTER SCHEMA app OWNER TO postgres',
    expected: only('owner', 'app'),
  },
  {
    name: 'a new schema',
    owner: 'CREATE SCHEMA side',
    expected: only('unknown-schema', 'side'),
  },
  {
    name: 'an object in the public schema',
    superuser: 'CREATE TYPE public.mood AS ENUM (); ALTER TYPE public.mood OWNER TO app_owner',
    expected: only('unknown-schema', 'public.mood'),
  },
  ...['TRUNCATE', 'TRIGGER', 'REFERENCES', 'MAINTAIN'].map((privilege) => ({
    name: `${privilege} granted to app_runtime`,
    owner: `GRANT ${privilege} ON ${SAMPLE} TO app_runtime`,
    expected: only('runtime-grants', SAMPLE).concat(only('runtime-role', 'app_runtime')),
  })),
  {
    name: 'REFERENCES on one column granted to app_runtime',
    owner: `GRANT REFERENCES (id) ON ${SAMPLE} TO app_runtime`,
    expected: only('runtime-grants', SAMPLE).concat(only('runtime-role', 'app_runtime')),
  },
  {
    name: 'TRUNCATE granted to app_auth',
    owner: `GRANT TRUNCATE ON ${SAMPLE} TO app_auth`,
    expected: [
      ['runtime-grants', SAMPLE],
      ['runtime-role', 'app_auth'],
    ],
  },
  {
    name: 'SELECT granted to app_auth',
    owner: `GRANT SELECT ON ${SAMPLE} TO app_auth`,
    expected: only('auth-grants', SAMPLE),
  },
  {
    name: 'one column granted to app_auth',
    owner: `GRANT UPDATE (note) ON ${SAMPLE} TO app_auth`,
    expected: only('auth-grants', SAMPLE),
  },
  {
    name: 'USAGE on the application schema granted to app_auth',
    owner: 'GRANT USAGE ON SCHEMA app TO app_auth',
    expected: only('auth-grants', 'app'),
  },
  {
    name: 'a function granted to app_auth',
    owner: `CREATE FUNCTION app.lookup() RETURNS int LANGUAGE sql RETURN 1;
            GRANT EXECUTE ON FUNCTION app.lookup() TO app_auth`,
    expected: only('auth-grants', 'app.lookup()'),
  },
  {
    name: 'a table privilege granted to PUBLIC',
    owner: `GRANT SELECT ON ${SAMPLE} TO PUBLIC`,
    expected: [
      ['auth-grants', SAMPLE],
      ['runtime-grants', SAMPLE],
    ],
  },
  {
    name: 'a column privilege granted to PUBLIC',
    owner: `GRANT SELECT (note) ON ${SAMPLE} TO PUBLIC`,
    expected: [
      ['auth-grants', SAMPLE],
      ['runtime-grants', `${SAMPLE}.note`],
    ],
  },
  {
    name: 'a function executable by PUBLIC',
    owner: `CREATE FUNCTION app.open() RETURNS int LANGUAGE sql RETURN 1;
            GRANT EXECUTE ON FUNCTION app.open() TO PUBLIC`,
    expected: [
      ['auth-grants', 'app.open()'],
      ['runtime-grants', 'app.open()'],
    ],
  },
  {
    name: 'USAGE on a schema granted to PUBLIC',
    owner: 'GRANT USAGE ON SCHEMA app TO PUBLIC',
    expected: [
      ['auth-grants', 'app'],
      ['runtime-grants', 'app'],
    ],
  },
  {
    name: 'a grant option held by app_runtime',
    owner: `GRANT SELECT ON ${SAMPLE} TO app_runtime WITH GRANT OPTION`,
    expected: only('runtime-grants', SAMPLE),
  },
  {
    name: 'UPDATE on a sequence granted to app_runtime',
    owner: 'CREATE SEQUENCE app.counter; GRANT UPDATE ON SEQUENCE app.counter TO app_runtime',
    expected: only('runtime-grants', 'app.counter'),
  },
  {
    name: 'CREATE on the application schema granted to app_runtime',
    owner: 'GRANT CREATE ON SCHEMA app TO app_runtime',
    expected: [
      ['runtime-grants', 'app'],
      ['runtime-role', 'app_runtime'],
    ],
  },
  {
    name: 'CREATE on another schema granted to app_auth',
    owner: 'CREATE SCHEMA side; GRANT CREATE ON SCHEMA side TO app_auth',
    expected: [
      ['runtime-grants', 'side'],
      ['unknown-schema', 'side'],
    ],
  },
  {
    name: 'TEMPORARY on the database granted to app_auth',
    superuser: (database) => `GRANT TEMPORARY ON DATABASE ${database} TO app_auth`,
    expected: only('runtime-grants', 'database'),
  },
  {
    name: 'a journal table granted to app_runtime',
    owner: 'GRANT SELECT ON migrations.file_hash TO app_runtime',
    expected: only('runtime-grants', 'migrations.file_hash'),
  },
  {
    name: 'USAGE on the journal schema granted to app_auth',
    owner: 'GRANT USAGE ON SCHEMA migrations TO app_auth',
    expected: [
      ['auth-grants', 'migrations'],
      ['runtime-grants', 'migrations'],
    ],
  },
  {
    name: 'EXECUTE on new functions given back to PUBLIC',
    owner: 'ALTER DEFAULT PRIVILEGES FOR ROLE app_owner GRANT EXECUTE ON FUNCTIONS TO PUBLIC',
    expected: only('default-privileges', 'app_owner'),
  },
  ...[
    ['a default privilege for app_auth', 'IN SCHEMA app GRANT SELECT ON TABLES TO app_auth'],
    ['a default TRUNCATE for app_runtime', 'IN SCHEMA app GRANT TRUNCATE ON TABLES TO app_runtime'],
    ['a default for PUBLIC in one schema', 'IN SCHEMA app GRANT EXECUTE ON FUNCTIONS TO PUBLIC'],
    [
      'a default privilege that was taken away',
      'IN SCHEMA app REVOKE DELETE ON TABLES FROM app_runtime',
    ],
  ].map(([name = '', change = '']) => ({
    name,
    owner: `ALTER DEFAULT PRIVILEGES FOR ROLE app_owner ${change}`,
    expected: only('default-privileges', 'app_owner'),
  })),
  ...(['app_runtime', 'app_auth'] as const).map((role) => ({
    name: `a stored setting on ${role}`,
    superuser: (database: string) =>
      `ALTER ROLE ${role} IN DATABASE ${database} SET statement_timeout = 0`,
    expected: only('runtime-role', role),
  })),
  {
    name: 'a language that is not one of the built-in ones',
    superuser: 'CREATE LANGUAGE other HANDLER plpgsql_call_handler',
    expected: only('language', 'other'),
  },
  {
    name: 'a partition without row-level security of its own',
    owner: `CREATE TABLE app.log (tenant_id uuid NOT NULL, id uuid NOT NULL,
              PRIMARY KEY (tenant_id, id)) PARTITION BY HASH (tenant_id);
            ALTER TABLE app.log ENABLE ROW LEVEL SECURITY;
            ALTER TABLE app.log FORCE ROW LEVEL SECURITY;
            CREATE POLICY tenant_isolation ON app.log FOR ALL TO app_runtime
              USING (${TENANT}) WITH CHECK (${TENANT});
            CREATE TABLE app.log_0 PARTITION OF app.log FOR VALUES WITH (MODULUS 1, REMAINDER 0)`,
    expected: [
      ['policy-exact', 'app.log_0'],
      ['rls-enabled', 'app.log_0'],
      ['rls-forced', 'app.log_0'],
    ],
  },
  {
    name: 'a table that inherits from another',
    owner: `${table('app.parent')};
            CREATE TABLE app.child (PRIMARY KEY (tenant_id, id)) INHERITS (app.parent);
            ALTER TABLE app.child ENABLE ROW LEVEL SECURITY;
            ALTER TABLE app.child FORCE ROW LEVEL SECURITY;
            CREATE POLICY tenant_isolation ON app.child FOR ALL TO app_runtime
              USING (${TENANT}) WITH CHECK (${TENANT})`,
    expected: only('unknown-relation', 'app.child'),
  },
  {
    name: 'a relation kind the gate does not know',
    owner: 'CREATE SEQUENCE app.odd',
    superuser: `UPDATE pg_catalog.pg_class SET relkind = 'z' WHERE oid = 'app.odd'::regclass`,
    expected: only('unknown-relation', 'app.odd'),
  },
];

const pairs = (violations: Violation[]) =>
  [...new Set(violations.map((v) => `${v.rule} ${v.object}`))].sort();
const expectedPairs = (expected: Expected[]) =>
  expected.map(([rule, object]) => `${rule} ${object}`).sort();

let database: Database;

beforeEach(async () => {
  database = await migratedDatabase([sampleRoot]);
});

afterEach(async () => {
  await database.dispose();
});

describe('the sample schema', () => {
  it('has no violation and exactly two tenant tables', async () => {
    const { tenantTables, violations } = await database.audit();
    expect(violations).toEqual([]);
    expect(tenantTables).toEqual([
      { schema: 'app', name: 'leak_sample' },
      { schema: 'app', name: 'leak_sample_child' },
    ]);
  });

  it('stays green with harmless additions', async () => {
    await database.owner.query(`
      CREATE VIEW app.honest WITH (security_invoker = true) AS SELECT * FROM ${SAMPLE};
      CREATE SEQUENCE app.counter;
      CREATE TYPE app.mood AS ENUM ('calm');
      CREATE TYPE app.pair AS (a int, b int);
      CREATE FUNCTION app.plain() RETURNS int LANGUAGE sql RETURN 1;
      GRANT EXECUTE ON FUNCTION app.plain() TO app_runtime;
      CREATE TABLE app.log (tenant_id uuid NOT NULL, id uuid NOT NULL,
        PRIMARY KEY (tenant_id, id)) PARTITION BY HASH (tenant_id);
      CREATE TABLE app.log_0 PARTITION OF app.log FOR VALUES WITH (MODULUS 1, REMAINDER 0);
    `);
    for (const name of ['app.log', 'app.log_0']) {
      await database.owner.query(
        `ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;
         ALTER TABLE ${name} FORCE ROW LEVEL SECURITY;
         CREATE POLICY tenant_isolation ON ${name} FOR ALL TO app_runtime
           USING (${TENANT}) WITH CHECK (${TENANT})`,
      );
    }
    const { tenantTables, violations } = await database.audit();
    expect(violations).toEqual([]);
    expect(tenantTables).toHaveLength(4);
  });
});

describe('red', () => {
  it.each(RED)('$name', async ({ owner, superuser, expected }) => {
    const first = typeof superuser === 'function' ? superuser(database.name) : superuser;
    // A foreign server must exist before the owner uses it; the rest changes what the owner made.
    const before = first === FOREIGN_SERVER;
    if (first && before) await database.superuser.query(first);
    if (owner) await database.owner.query(owner);
    if (first && !before) await database.superuser.query(first);
    const { violations } = await database.audit();
    expect(pairs(violations), JSON.stringify(violations, null, 2)).toEqual(expectedPairs(expected));
  });

  it('fewer tenant tables than MIN_TENANT_TABLES', async () => {
    expect((await database.audit(ALLOWLIST, 2)).violations).toEqual([]);
    const { violations } = await database.audit(ALLOWLIST, 3);
    expect(pairs(violations)).toEqual(['min-tenant-tables tenant tables']);
  });

  it('an application schema that is not there', async () => {
    await database.owner.query('DROP SCHEMA app CASCADE');
    const { violations } = await database.audit();
    expect(pairs(violations)).toContain('empty-catalog app');
  });

  it.each(['pgcrypto', 'lo'])('the extension %s and its functions', async (extension) => {
    await database.owner.query(`CREATE EXTENSION ${extension} SCHEMA app`);
    const { violations } = await database.audit();
    const found = pairs(violations);
    expect(found).toContain(`extension ${extension}`);
    const call = extension === 'pgcrypto' ? 'app.digest(text, text)' : 'app.lo_manage()';
    expect(found).toContain(`extension-function ${call}`);
    expect(found).toContain(`runtime-grants ${call}`);
  });

  // The image ships without libperl and libtcl, so neither extension can really be installed
  // here: the catalog rows are written the way an image that has them would leave them.
  it.each(['plperl', 'pltcl'])('the extension %s, even when allowlisted', async (extension) => {
    await database.owner.query('CREATE EXTENSION lo SCHEMA app');
    await database.superuser.query(
      `UPDATE pg_catalog.pg_extension SET extname = '${extension}' WHERE extname = 'lo';
       CREATE TRUSTED LANGUAGE ${extension} HANDLER plpgsql_call_handler`,
    );
    const { violations } = await database.audit([
      ...ALLOWLIST,
      { object: extension, exempts: ['extension'], reason: 'test' },
    ]);
    expect(pairs(violations)).toEqual(
      expect.arrayContaining([
        `extension ${extension}`,
        `language ${extension}`,
        `stale-allowlist ${extension}`,
      ]),
    );
  });

  it('an allowlisted extension still may not open its functions', async () => {
    await database.owner.query('CREATE EXTENSION pgcrypto SCHEMA app');
    const { violations } = await database.audit([
      ...ALLOWLIST,
      { object: 'pgcrypto', exempts: ['extension'], reason: 'test' },
    ]);
    const found = pairs(violations);
    expect(found).not.toContain('extension pgcrypto');
    expect(found).toContain('extension-function app.digest(text, text)');
    expect(found).toContain('runtime-grants app.digest(text, text)');
  });

  it('a connection that is not the role it stands for', async () => {
    const { app_runtime, app_auth } = database.roleClients;
    const { violations } = await auditCatalog(database.owner, ALLOWLIST, {
      roleClients: { app_runtime: app_auth, app_auth: app_runtime },
      minTenantTables: 0,
    });
    expect(pairs(violations)).toEqual(['runtime-role app_auth', 'runtime-role app_runtime']);
  });
});

describe('the allowlist', () => {
  const audit = async (...entries: AllowlistEntry[]) =>
    pairs((await database.audit([...ALLOWLIST, ...entries])).violations);
  const entry = (
    object: string,
    exempts: AllowlistEntry['exempts'],
    more: Partial<AllowlistEntry> = {},
  ): AllowlistEntry => ({ object, exempts, reason: 'test', ...more });

  it.each<[string, AllowlistEntry]>([
    ['an entry that matches nothing', entry('app.gone', ['rls-forced'])],
    ['an entry whose rule finds nothing', entry(SAMPLE, ['rls-forced'])],
    ['an entry without a reason', entry('app.gone', ['rls-forced'], { reason: ' ' })],
    ['a wildcard entry', entry('app.*', ['rls-forced'])],
    ['an entry that exempts no rule', entry(SAMPLE, [])],
    ['an entry listed twice', entry('migrations', ['unknown-schema'])],
  ])('rejects %s', async (_name, stale) => {
    expect(await audit(stale)).toEqual([`stale-allowlist ${stale.object}`]);
  });

  it('cannot exempt a grant: an entry that tries is rejected and suppresses nothing', async () => {
    await database.owner.query(`GRANT TRUNCATE ON ${SAMPLE} TO app_runtime`);
    const grants = { object: SAMPLE, exempts: ['runtime-grants'], reason: 'test' };
    expect(await audit(grants as unknown as AllowlistEntry)).toEqual([
      `runtime-grants ${SAMPLE}`,
      'runtime-role app_runtime',
      `stale-allowlist ${SAMPLE}`,
    ]);
  });

  it('exempting policy-exact does not silence rls-forced on the same table', async () => {
    await database.owner.query(
      `ALTER TABLE ${SAMPLE} NO FORCE ROW LEVEL SECURITY;
       DROP POLICY tenant_isolation ON ${SAMPLE}`,
    );
    expect(await audit(entry(SAMPLE, ['policy-exact']))).toEqual([`rls-forced ${SAMPLE}`]);
  });

  const GLOBAL_TABLE = `
    CREATE TABLE app.plan (id uuid PRIMARY KEY);
    ALTER TABLE ${SAMPLE} ADD COLUMN plan_id uuid REFERENCES app.plan (id)`;
  const GLOBAL_ENTRIES = [
    entry('app.plan', [
      'tenant-column',
      'rls-enabled',
      'rls-forced',
      'policy-exact',
      'tenant-index',
    ]),
    entry('app.plan.plan_pkey', ['tenant-unique']),
  ];

  it('accepts a single-column foreign key to an allowlisted global table', async () => {
    await database.owner.query(GLOBAL_TABLE);
    const { tenantTables, violations } = await database.audit([...ALLOWLIST, ...GLOBAL_ENTRIES]);
    expect(violations).toEqual([]);
    expect(tenantTables).toHaveLength(2);
  });

  it('rejects a foreign key from a global table into a tenant table', async () => {
    await database.owner.query(
      `${GLOBAL_TABLE};
       ALTER TABLE ${SAMPLE} ADD CONSTRAINT by_id UNIQUE (id);
       ALTER TABLE app.plan ADD COLUMN sample_id uuid CONSTRAINT back REFERENCES ${SAMPLE} (id)`,
    );
    expect(await audit(...GLOBAL_ENTRIES, entry(`${SAMPLE}.by_id`, ['tenant-unique']))).toEqual([
      'composite-fk app.plan.back',
    ]);
  });

  it.each([`SET search_path = ''`, 'SET search_path = pg_catalog, app, pg_temp'])(
    'accepts an allowlisted SECURITY DEFINER function with %s',
    async (options) => {
      await database.owner.query(definer('app.allowed', options));
      expect(await audit(entry('app.allowed()', ['definer-function']))).toEqual([]);
    },
  );

  it.each([
    '',
    'SET search_path = public',
    'SET search_path = app',
    'SET search_path = pg_temp, app',
    'SET search_path = "$user", pg_temp',
  ])('rejects an allowlisted SECURITY DEFINER function with "%s"', async (options) => {
    await database.owner.query(definer('app.allowed', options));
    expect(await audit(entry('app.allowed()', ['definer-function']))).toEqual([
      'definer-function app.allowed()',
    ]);
  });

  const OWN_ROWS = `(id = (SELECT nullif(current_setting('app.tenant_id'::text, true), ''::text))::uuid)`;
  const replaced = (using: string) =>
    entry(SAMPLE, ['policy-exact'], {
      replacement: {
        name: 'own_row',
        roles: ['app_runtime'],
        command: 'SELECT',
        using,
        check: null,
      },
    });
  const OWN_POLICY = `DROP POLICY tenant_isolation ON ${SAMPLE};
    CREATE POLICY own_row ON ${SAMPLE} FOR SELECT TO app_runtime
      USING (id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))`;

  /** The exact text PostgreSQL prints for the replacement policy of this database. */
  const printed = async () => {
    await database.owner.query('BEGIN; SET LOCAL search_path = pg_catalog, pg_temp');
    const { rows } = await database.owner.query<{ using: string }>(
      `SELECT pg_get_expr(polqual, polrelid) AS using FROM pg_policy WHERE polname = 'own_row'`,
    );
    await database.owner.query('ROLLBACK');
    return rows[0]?.using ?? '';
  };

  it('accepts exactly the replacement policy', async () => {
    await database.owner.query(OWN_POLICY);
    expect(await audit(replaced(await printed()))).toEqual([]);
  });

  it.each([
    ['another expression', OWN_ROWS.replace('id =', 'tenant_id =')],
    ['true', 'true'],
  ])('rejects a policy that differs from the replacement: %s', async (_name, using) => {
    await database.owner.query(OWN_POLICY);
    expect(await audit(replaced(using))).toEqual([`policy-exact ${SAMPLE}`]);
  });

  it('rejects the replacement plus a second policy', async () => {
    await database.owner.query(
      `${OWN_POLICY}; CREATE POLICY open ON ${SAMPLE} TO app_runtime USING (true)`,
    );
    expect(await audit(replaced(await printed()))).toEqual([`policy-exact ${SAMPLE}`]);
  });

  it.each([
    [
      'calls an application function',
      'CREATE FUNCTION app.visible(uuid) RETURNS boolean LANGUAGE sql RETURN true',
      'app.visible(id)',
    ],
    [
      'casts to an application domain',
      'CREATE DOMAIN app.seen AS uuid CHECK (VALUE IS NOT NULL)',
      '(id::app.seen) IS NOT NULL',
    ],
  ])('rejects a replacement policy that %s', async (_name, helper, using) => {
    await database.owner.query(
      `${helper};
       DROP POLICY tenant_isolation ON ${SAMPLE};
       CREATE POLICY own_row ON ${SAMPLE} FOR SELECT TO app_runtime USING (${using})`,
    );
    expect(await audit(replaced(await printed()))).toEqual([`policy-exact ${SAMPLE}`]);
  });

  it.each<[string, string, AllowlistEntry]>([
    [
      'a materialized view',
      `CREATE MATERIALIZED VIEW app.cache AS SELECT 1 AS one`,
      entry('app.cache', ['view-invoker']),
    ],
    [
      'a trigger',
      `CREATE FUNCTION app.keep() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';
       CREATE TRIGGER keep BEFORE UPDATE ON ${SAMPLE} FOR EACH ROW EXECUTE FUNCTION app.keep()`,
      entry(`${SAMPLE}.keep`, ['table-trigger']),
    ],
    [
      'a privilege of app_auth',
      `GRANT SELECT ON ${SAMPLE} TO app_auth`,
      entry(SAMPLE, ['auth-grants']),
    ],
  ])('accepts %s it names', async (_name, sql, allowed) => {
    await database.owner.query(sql);
    expect(await audit(allowed)).toEqual([]);
  });
});
