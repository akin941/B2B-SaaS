/**
 * The gate tested both ways on the real schema with the sample tables: green as it is, red on every violation created
 * in a scratch database, naming the rule and the object.
 */
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ALLOWLIST,
  type AllowlistEntry,
  type AllowlistItem,
  type LibrarySchemaEntry,
  type ReplacementPolicy,
  type RuleId,
  personCondition,
} from '../../src/leak-gate/allowlist.ts';
import { auditCatalog, type Violation } from '../../src/leak-gate/catalog.ts';
import { findMigrationRoots } from '@aibos/db/migrate';
import { repositoryRoot } from '@aibos/db/test-support';
import { migratedDatabase, sampleRoot, type Database } from './database.ts';

const SETTING = `nullif(current_setting('app.tenant_id', true), '')::uuid`;
const TENANT = `tenant_id = (SELECT ${SETTING})`;
const PERSON = `user_id = (SELECT nullif(current_setting('app.user_id', true), '')::uuid)`;
const SAMPLE = 'app.leak_sample';
const OPENER = 'app.open_tenant_transaction(uuid, text)';
const USER_OPENER = 'app.open_user_transaction(uuid)';
const CHILD = 'app.leak_sample_child';
const TENANTS = 'app.tenant';
const USERS = 'app.app_user';
const MEMBERS = 'app.membership';
const JOBS = 'pgboss.job_common';
const EVENTS = 'app.audit_event';
const ACTIVE = 'app.active_tenant';
const PLATFORM = 'app.platform_audit_event';
const REFUSE = 'app.refuse_audit_change()';
/** What every database here holds beside what a case adds. */
const TABLES = [
  ...[SAMPLE, CHILD].map((name) => ({ name, tenantColumn: 'tenant_id', auth: [] as string[] })),
  { name: MEMBERS, tenantColumn: 'tenant_id', auth: ['SELECT(id,tenant_id,user_id,type,status)'] },
  { name: 'app.org_node', tenantColumn: 'tenant_id', auth: [] },
  { name: EVENTS, tenantColumn: 'tenant_id', auth: [] },
  { name: 'app.processed_event', tenantColumn: 'tenant_id', auth: [] },
  { name: 'app.entitlement', tenantColumn: 'tenant_id', auth: [] },
  { name: 'app.module_state', tenantColumn: 'tenant_id', auth: [] },
  { name: 'app.role', tenantColumn: 'tenant_id', auth: [] },
  { name: 'app.role_grant', tenantColumn: 'tenant_id', auth: [] },
  { name: 'app.role_assignment', tenantColumn: 'tenant_id', auth: [] },
  { name: TENANTS, tenantColumn: 'id', auth: ['SELECT(id,slug,name,locale,status)'] },
].map(({ name, ...rest }) => ({ schema: 'app', name: name.slice('app.'.length), ...rest }));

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
      ['tenant-primary-key', 'app.bad'],
      ['tenant-unique', 'app.bad.bad_pkey'],
    ],
  },
  {
    name: 'a nullable tenant_id',
    owner: table('app.bad', {
      columns: 'tenant_id uuid, id uuid NOT NULL',
      key: 'UNIQUE (tenant_id, id)',
    }),
    expected: [
      ['tenant-column', 'app.bad'],
      ['tenant-primary-key', 'app.bad'],
    ],
  },
  {
    name: 'a NOT NULL on tenant_id that was never validated',
    owner: `${table('app.bad', {
      columns: 'tenant_id uuid, id uuid NOT NULL',
      key: 'UNIQUE (tenant_id, id)',
    })}; ALTER TABLE app.bad ADD CONSTRAINT late NOT NULL tenant_id NOT VALID`,
    expected: [
      ['tenant-column', 'app.bad'],
      ['tenant-primary-key', 'app.bad'],
    ],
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
    expected: [
      ['rls-enabled', SAMPLE],
      ['runtime-role', 'app_runtime'],
    ],
  },
  {
    name: 'row-level security not forced',
    owner: `ALTER TABLE ${SAMPLE} NO FORCE ROW LEVEL SECURITY`,
    expected: [
      ['rls-forced', SAMPLE],
      ['runtime-role', 'app_runtime'],
    ],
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
  ].map(([name = '', definition = '']): Red => ({
    name,
    owner: policy(definition),
    // Start-up refuses the policies that are plainly open; the rest is for this gate.
    expected: only('policy-exact', SAMPLE).concat(
      /\(true\)/.test(definition) ? only('runtime-role', 'app_runtime') : [],
    ),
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
    expected: [
      ['policy-exact', SAMPLE],
      ['runtime-role', 'app_runtime'],
    ],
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
    expected: [
      ['tenant-index', 'app.bad'],
      ['tenant-primary-key', 'app.bad'],
    ],
  },
  {
    name: 'only a partial index on tenant_id',
    owner: `${table('app.bad', { key: 'PRIMARY KEY (id, tenant_id)' })};
            CREATE INDEX ON app.bad (tenant_id) WHERE id IS NOT NULL`,
    expected: [
      ['tenant-index', 'app.bad'],
      ['tenant-primary-key', 'app.bad'],
    ],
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
    name: 'a table without a primary key, only an index on tenant_id',
    owner: `${table('app.bad', { key: '' })}; CREATE INDEX ON app.bad (tenant_id)`,
    expected: only('tenant-primary-key', 'app.bad'),
  },
  {
    name: 'a foreign key that was never validated',
    owner: `ALTER TABLE ${CHILD} ADD CONSTRAINT late FOREIGN KEY (tenant_id, parent_id)
              REFERENCES ${SAMPLE} (tenant_id, id) NOT VALID`,
    expected: only('composite-fk', `${CHILD}.late`),
  },
  // Referential actions run without row-level security: a deleted parent would hand the row over.
  ...[
    ['a fixed tenant', `'00000000-0000-4000-8000-000000000001'`],
    ['another setting', `current_setting('app.other', true)::uuid`],
  ].map(([source = '', value = '']): Red => ({
    name: `SET DEFAULT with ${source}`,
    owner: `ALTER TABLE ${CHILD} ALTER tenant_id SET DEFAULT ${value},
              ADD CONSTRAINT moving FOREIGN KEY (tenant_id, parent_id)
              REFERENCES ${SAMPLE} (tenant_id, id) ON DELETE SET DEFAULT`,
    expected: [
      ['fk-action', `${CHILD}.moving`],
      ['tenant-column', CHILD],
    ],
  })),
  ...[
    'ON DELETE SET DEFAULT',
    'ON DELETE SET NULL',
    'ON DELETE SET NULL (tenant_id, parent_id)',
    'ON UPDATE SET NULL',
    'ON UPDATE SET DEFAULT',
  ].map((action): Red => ({
    name: `tenant_id written ${action}`,
    owner: `ALTER TABLE ${CHILD} ADD CONSTRAINT moving FOREIGN KEY (tenant_id, parent_id)
              REFERENCES ${SAMPLE} (tenant_id, id) ${action}`,
    expected: only('fk-action', `${CHILD}.moving`),
  })),
  {
    name: 'a tenant_id default to a fixed tenant',
    owner: `ALTER TABLE ${SAMPLE} ALTER tenant_id
              SET DEFAULT '00000000-0000-4000-8000-000000000001'`,
    expected: only('tenant-column', SAMPLE),
  },
  {
    name: 'a tenant_id default without NULLIF',
    owner: `ALTER TABLE ${SAMPLE} ALTER tenant_id
              SET DEFAULT current_setting('app.tenant_id', true)::uuid`,
    expected: only('tenant-column', SAMPLE),
  },
  {
    name: 'a tenant_id default with a custom operator',
    owner: `CREATE FUNCTION app.never(text, text) RETURNS boolean LANGUAGE sql RETURN false;
            CREATE OPERATOR app.= (LEFTARG = text, RIGHTARG = text, FUNCTION = app.never);
            SET search_path = app, pg_catalog;
            ALTER TABLE ${SAMPLE} ALTER tenant_id SET DEFAULT ${SETTING};
            RESET search_path`,
    expected: only('tenant-column', SAMPLE),
  },
  {
    name: 'a custom operator hidden inside the printed policy',
    owner: `CREATE FUNCTION app.never(text, text) RETURNS boolean LANGUAGE sql RETURN false;
            CREATE OPERATOR app.= (LEFTARG = text, RIGHTARG = text, FUNCTION = app.never);
            SET search_path = app, pg_catalog;
            ${policy(`TO app_runtime USING (${TENANT}) WITH CHECK (${TENANT})`)};
            RESET search_path`,
    expected: only('policy-exact', SAMPLE),
  },
  {
    name: 'SELECT on a sequence granted to app_runtime',
    owner: 'CREATE SEQUENCE app.counter; GRANT SELECT ON SEQUENCE app.counter TO app_runtime',
    expected: only('runtime-grants', 'app.counter'),
  },
  {
    name: 'CREATE on the database granted to app_runtime',
    superuser: (database) => `GRANT CREATE ON DATABASE ${database} TO app_runtime`,
    expected: [
      ['runtime-grants', 'database'],
      ['runtime-role', 'app_runtime'],
    ],
  },
  {
    name: 'USAGE on a sequence of the journal schema',
    owner:
      'CREATE SEQUENCE migrations.counter; GRANT USAGE ON SEQUENCE migrations.counter TO app_runtime',
    expected: only('runtime-grants', 'migrations.counter'),
  },
  {
    name: 'a foreign server',
    superuser: FOREIGN_SERVER,
    expected: [
      ['foreign-data-wrapper', 'sample_wrapper'],
      ['foreign-server', 'sample_server'],
    ],
  },
  {
    name: 'a publication',
    owner: `CREATE PUBLICATION everything FOR TABLE ${SAMPLE}`,
    expected: only('publication', 'everything'),
  },
  {
    name: 'an event trigger',
    owner: `CREATE FUNCTION app.on_change() RETURNS event_trigger LANGUAGE plpgsql
              AS 'BEGIN END'`,
    superuser: `CREATE EVENT TRIGGER watch ON ddl_command_end EXECUTE FUNCTION app.on_change()`,
    expected: only('event-trigger', 'watch'),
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
    expected: [
      ['foreign-data-wrapper', 'sample_wrapper'],
      ['foreign-server', 'sample_server'],
      ['view-invoker', 'app.remote'],
    ],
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
    expected: [
      ['owner', 'app'],
      ['runtime-role', 'app_auth'],
      ['runtime-role', 'app_queue'],
      ['runtime-role', 'app_runtime'],
    ],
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
    name: 'USAGE on the application schema taken from app_auth',
    owner: 'REVOKE USAGE ON SCHEMA app FROM app_auth',
    expected: [
      ['exact-privileges', 'app'],
      ['stale-allowlist', 'app'],
    ],
  },
  {
    name: 'USAGE on another schema granted to app_auth',
    owner: 'CREATE SCHEMA side; GRANT USAGE ON SCHEMA side TO app_auth',
    expected: [
      ['auth-grants', 'side'],
      ['unknown-schema', 'side'],
    ],
  },
  {
    name: 'a function granted to app_auth',
    owner: `CREATE FUNCTION app.lookup() RETURNS int LANGUAGE sql RETURN 1;
            GRANT EXECUTE ON FUNCTION app.lookup() TO app_auth`,
    expected: [
      ['auth-grants', 'app.lookup()'],
      ['executable-function', 'app.lookup()'],
      ['runtime-role', 'app_auth'],
    ],
  },
  {
    name: 'a table privilege granted to PUBLIC',
    owner: `GRANT SELECT ON ${SAMPLE} TO PUBLIC`,
    expected: [
      ['auth-grants', SAMPLE],
      ['runtime-grants', SAMPLE],
      ['runtime-role', 'app_queue'],
    ],
  },
  {
    name: 'a column privilege granted to PUBLIC',
    owner: `GRANT SELECT (note) ON ${SAMPLE} TO PUBLIC`,
    expected: [
      ['auth-grants', SAMPLE],
      ['runtime-grants', SAMPLE],
      ['runtime-grants', `${SAMPLE}.note`],
      ['runtime-role', 'app_queue'],
    ],
  },
  {
    name: 'a function executable by PUBLIC',
    owner: `CREATE FUNCTION app.open() RETURNS int LANGUAGE sql RETURN 1;
            GRANT EXECUTE ON FUNCTION app.open() TO PUBLIC`,
    expected: [
      ['auth-grants', 'app.open()'],
      ['executable-function', 'app.open()'],
      ['runtime-grants', 'app.open()'],
      ['runtime-role', 'app_auth'],
      ['runtime-role', 'app_queue'],
      ['runtime-role', 'app_runtime'],
    ],
  },
  {
    // It would do for its caller what set_config may not: SECURITY DEFINER or not.
    name: 'an ordinary function that runs SQL text, granted to app_runtime',
    owner: `CREATE FUNCTION app.run(query text) RETURNS text LANGUAGE plpgsql
              AS 'DECLARE result text; BEGIN EXECUTE query INTO result; RETURN result; END';
            GRANT EXECUTE ON FUNCTION app.run(text) TO app_runtime`,
    expected: [
      ['executable-function', 'app.run(text)'],
      ['runtime-role', 'app_runtime'],
    ],
  },
  {
    name: 'the opener with another body',
    owner: `CREATE OR REPLACE FUNCTION app.open_tenant_transaction(tenant uuid, actor text)
              RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS 'BEGIN END'`,
    expected: only('exact-definition', OPENER),
  },
  {
    name: 'the opener with another safe search_path',
    owner: `ALTER FUNCTION ${OPENER} SET search_path = pg_catalog, pg_temp`,
    expected: only('exact-definition', OPENER),
  },
  {
    name: 'the opener without SECURITY DEFINER',
    owner: `ALTER FUNCTION ${OPENER} SECURITY INVOKER`,
    expected: [
      ['exact-definition', OPENER],
      ['stale-allowlist', OPENER],
    ],
  },
  {
    name: 'the opener without its fixed search_path',
    owner: `ALTER FUNCTION ${OPENER} RESET search_path`,
    expected: [
      ['definer-function', OPENER],
      ['exact-definition', OPENER],
    ],
  },
  {
    name: 'the opener owned by another role',
    superuser: `ALTER FUNCTION ${OPENER} OWNER TO postgres`,
    expected: only('owner', OPENER),
  },
  {
    name: 'the opener granted to app_auth',
    owner: `GRANT EXECUTE ON FUNCTION ${OPENER} TO app_auth`,
    expected: [
      ['auth-grants', OPENER],
      ['exact-privileges', OPENER],
      ['runtime-role', 'app_auth'],
      ['runtime-role', 'app_runtime'],
    ],
  },
  {
    name: 'the opener taken from app_runtime',
    owner: `REVOKE EXECUTE ON FUNCTION ${OPENER} FROM app_runtime`,
    expected: [
      ['exact-privileges', OPENER],
      ['runtime-role', 'app_runtime'],
      ['stale-allowlist', OPENER],
    ],
  },
  {
    name: 'no opener',
    owner: `DROP FUNCTION ${OPENER}`,
    expected: [
      ['exact-privileges', OPENER],
      ['runtime-role', 'app_runtime'],
      ['stale-allowlist', OPENER],
    ],
  },
  {
    name: 'set_config open to PUBLIC again',
    superuser: 'GRANT EXECUTE ON FUNCTION set_config(text, text, boolean) TO PUBLIC',
    expected: [
      ['runtime-role', 'app_auth'],
      ['runtime-role', 'app_queue'],
      ['runtime-role', 'app_runtime'],
    ],
  },
  {
    name: 'USAGE on a schema granted to PUBLIC',
    owner: 'GRANT USAGE ON SCHEMA app TO PUBLIC',
    // The other two have it by an entry; app_queue must not.
    expected: [
      ['exact-privileges', 'app'],
      ['runtime-grants', 'app'],
      ['runtime-role', 'app_queue'],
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
      ['exact-privileges', 'app'],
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
    expected: only('runtime-grants', 'database').concat(only('runtime-role', 'app_auth')),
  },
  {
    name: 'TEMPORARY on the database granted to app_queue',
    superuser: (database) => `GRANT TEMPORARY ON DATABASE ${database} TO app_queue`,
    expected: only('runtime-grants', 'database').concat(only('runtime-role', 'app_queue')),
  },
  // Without one of these the queue's upkeep, a migration or a tree change fails, and nothing at
  // start-up says so.
  ...(
    [
      ['app_queue', 'pg_advisory_xact_lock(bigint)'],
      ['app_queue', 'pg_try_advisory_xact_lock(bigint)'],
      ['app_owner', 'pg_advisory_lock(bigint)'],
      ['app_owner', 'pg_try_advisory_xact_lock(bigint)'],
    ] as const
  ).map(([role, builtin]) => ({
    name: `${role} without ${builtin}`,
    superuser: `REVOKE EXECUTE ON FUNCTION pg_catalog.${builtin} FROM ${role}`,
    expected: only('needed-builtin', builtin),
  })),
  {
    name: 'a journal table granted to app_runtime',
    owner: 'GRANT SELECT ON migrations.file_hash TO app_runtime',
    expected: [
      ['exact-privileges', 'migrations.file_hash'],
      ['runtime-grants', 'migrations.file_hash'],
    ],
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
  ...(['app_runtime', 'app_auth', 'app_queue'] as const).map((role) => ({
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
      ['runtime-role', 'app_runtime'],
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
  // app_auth: every policy and every grant that is not on the allowlist.
  ...[SAMPLE, MEMBERS, TENANTS, USERS].map((name): Red => ({
    name: `a policy for app_auth that nobody listed on ${name}`,
    owner: `CREATE POLICY more ON ${name} FOR SELECT TO app_auth USING (true)`,
    // It can do nothing with the sample table, whatever the policy.
    expected: only('policy-exact', name).concat(
      name === SAMPLE ? [] : only('runtime-role', 'app_auth'),
    ),
  })),
  ...[
    [MEMBERS, 'INSERT'],
    [MEMBERS, 'UPDATE (status)'],
    [MEMBERS, 'DELETE'],
    // Table-wide, a column added later would be read without anybody granting it.
    [MEMBERS, 'SELECT'],
    [MEMBERS, 'SELECT (version)'],
    [MEMBERS, 'SELECT (home_node_id)'],
    [TENANTS, 'SELECT (base_currency)'],
    [TENANTS, 'SELECT'],
    [TENANTS, 'UPDATE'],
    [USERS, 'UPDATE (id)'],
    [USERS, 'UPDATE (email)'],
    [USERS, 'DELETE'],
    [ACTIVE, 'SELECT'],
    [ACTIVE, 'UPDATE (user_id)'],
    [ACTIVE, 'UPDATE (session_ref)'],
  ].map(([name = '', privilege = '']): Red => ({
    name: `${privilege} on ${name} granted to app_auth`,
    owner: `GRANT ${privilege} ON ${name} TO app_auth`,
    expected: only('exact-privileges', name),
  })),
  {
    name: 'SELECT on app.org_node granted to app_auth',
    owner: 'GRANT SELECT ON app.org_node TO app_auth',
    expected: [
      ['auth-grants', 'app.org_node'],
      ['exact-privileges', 'app.org_node'],
    ],
  },
  ...[
    [MEMBERS, 'UPDATE (user_id)'],
    [MEMBERS, 'DELETE'],
    [MEMBERS, 'UPDATE (home_node_id)'],
    ['app.org_node', 'DELETE'],
    ['app.org_node', 'UPDATE'],
    ['app.org_node', 'UPDATE (tenant_id)'],
    ['app.org_node', 'UPDATE (id)'],
    ['app.org_node', 'UPDATE (type)'],
    [TENANTS, 'UPDATE (status)'],
    [TENANTS, 'UPDATE (slug)'],
    [USERS, 'SELECT (auth_subject)'],
    [TENANTS, 'DELETE'],
    [USERS, 'INSERT'],
    [USERS, 'UPDATE (email)'],
    [USERS, 'DELETE'],
    [ACTIVE, 'SELECT'],
    [ACTIVE, 'SELECT (session_ref)'],
    [ACTIVE, 'INSERT'],
    [ACTIVE, 'UPDATE'],
    [ACTIVE, 'DELETE'],
  ].map(([name = '', privilege = '']): Red => ({
    name: `${privilege} on ${name} granted to app_runtime`,
    owner: `GRANT ${privilege} ON ${name} TO app_runtime`,
    expected: only('exact-privileges', name),
  })),
  ...[
    [MEMBERS, 'own_memberships', 'true'],
    [MEMBERS, 'own_memberships', `${PERSON} OR type = 'external'`],
    [MEMBERS, 'own_memberships', `user_id = (SELECT current_setting('app.user_id', true)::uuid)`],
    [TENANTS, 'own_tenants', 'true'],
    [TENANTS, 'own_tenants', `EXISTS (SELECT FROM ${MEMBERS})`],
    [TENANTS, 'tenant_isolation', 'true'],
    [USERS, 'own_account', 'true'],
    [USERS, 'own_account', `${PERSON.replace('user_id', 'id')} OR email LIKE '%.test'`],
    [USERS, 'tenant_members', 'true'],
    [USERS, 'tenant_members', `EXISTS (SELECT FROM ${MEMBERS})`],
    [ACTIVE, 'own_active_tenant', 'true'],
    [ACTIVE, 'own_active_tenant', `${PERSON} OR session_ref = 'x'`],
  ].map(([name = '', which = '', using = '']): Red => ({
    name: `${which} on ${name} USING (${using})`,
    owner: `ALTER POLICY ${which} ON ${name} USING (${using})`,
    expected: only('policy-exact', name).concat(
      using === 'true'
        ? only('runtime-role', which.startsWith('own_') ? 'app_auth' : 'app_runtime')
        : [],
    ),
  })),
  ...[TENANTS, USERS, MEMBERS].map((name): Red => ({
    name: `row-level security not forced on ${name}`,
    owner: `ALTER TABLE ${name} NO FORCE ROW LEVEL SECURITY`,
    expected: [
      ['rls-forced', name],
      ['runtime-role', 'app_auth'],
      ['runtime-role', 'app_runtime'],
    ],
  })),
  ...(['app_runtime', 'app_auth'] as const).map((role): Red => ({
    name: `a new column of a global table that ${role} reads through a grant on the whole table`,
    owner: `ALTER TABLE ${USERS} ADD COLUMN mfa_secret text; GRANT SELECT ON ${USERS} TO ${role}`,
    expected: only('exact-privileges', USERS),
  })),
  // The job queue: app_runtime adds a job and reads none, app_queue has nothing outside of it. What
  // is said here about their columns, start-up says too.
  ...[
    ['app_runtime', 'SELECT', JOBS],
    ['app_runtime', 'SELECT (data)', JOBS],
    ['app_runtime', 'SELECT (id)', JOBS],
    ['app_runtime', 'SELECT', 'pgboss.job'],
    ['app_runtime', 'UPDATE (data)', JOBS],
    ['app_runtime', 'DELETE', JOBS],
    ['app_runtime', 'INSERT (state, priority, start_after)', JOBS],
    ['app_runtime', 'SELECT (queued_count)', 'pgboss.queue'],
    ['app_runtime', 'INSERT', 'pgboss.subscription'],
    ['app_auth', 'SELECT', JOBS],
    ['app_auth', 'INSERT', JOBS],
    ['app_queue', 'INSERT', 'pgboss.queue'],
    ['app_queue', 'UPDATE', 'pgboss.queue'],
    ['app_queue', 'UPDATE (dead_letter)', 'pgboss.queue'],
    ['app_queue', 'INSERT', 'pgboss.subscription'],
  ].map(([role = '', privilege = '', name = '']): Red => ({
    name: `${privilege} on ${name} granted to ${role}`,
    owner: `GRANT ${privilege} ON ${name} TO ${role}`,
    expected: [
      ['exact-privileges', name],
      ['runtime-role', role],
    ],
  })),
  ...[
    [MEMBERS, 'SELECT'],
    [MEMBERS, 'SELECT (status)'],
    ['app.processed_event', 'DELETE'],
    [ACTIVE, 'SELECT'],
    [ACTIVE, 'SELECT (session_ref)'],
    [TENANTS, 'SELECT'],
    [USERS, 'SELECT (email)'],
  ].map(([name = '', privilege = '']): Red => ({
    name: `${privilege} on ${name} granted to app_queue`,
    owner: `GRANT ${privilege} ON ${name} TO app_queue`,
    expected: [
      ['exact-privileges', name],
      ['runtime-grants', name],
      ['runtime-role', 'app_queue'],
    ],
  })),
  {
    name: 'a table nobody listed, granted to app_queue',
    owner: `GRANT SELECT ON ${SAMPLE} TO app_queue`,
    expected: [
      ['runtime-grants', SAMPLE],
      ['runtime-role', 'app_queue'],
    ],
  },
  {
    name: 'USAGE on the application schema granted to app_queue',
    owner: 'GRANT USAGE ON SCHEMA app TO app_queue',
    expected: [
      ['exact-privileges', 'app'],
      ['runtime-grants', 'app'],
      ['runtime-role', 'app_queue'],
    ],
  },
  {
    name: 'the opener granted to app_queue',
    owner: `GRANT EXECUTE ON FUNCTION ${OPENER} TO app_queue`,
    expected: [
      ['exact-privileges', OPENER],
      ['runtime-grants', OPENER],
      ['runtime-role', 'app_queue'],
      ['runtime-role', 'app_runtime'],
    ],
  },
  {
    name: 'USAGE on the schema of the queue granted to app_auth',
    owner: 'GRANT USAGE ON SCHEMA pgboss TO app_auth',
    expected: [
      ['exact-privileges', 'pgboss'],
      ['runtime-role', 'app_auth'],
    ],
  },
  ...(['app_runtime', 'app_queue'] as const).flatMap((role): Red[] => [
    {
      name: `CREATE on the schema of the queue granted to ${role}`,
      owner: `GRANT CREATE ON SCHEMA pgboss TO ${role}`,
      expected: [
        ['exact-privileges', 'pgboss'],
        ['runtime-grants', 'pgboss'],
        ['runtime-role', role],
      ],
    },
    {
      name: `the function that makes a queue granted to ${role}`,
      owner: `GRANT EXECUTE ON FUNCTION pgboss.create_queue(text, jsonb) TO ${role}`,
      expected: [
        ['executable-function', 'pgboss.create_queue(text, jsonb)'],
        ['runtime-role', role],
      ],
    },
  ]),
  {
    name: 'a job taken for any tenant',
    owner: `ALTER POLICY publish_own ON ${JOBS} WITH CHECK (true)`,
    expected: only('policy-exact', JOBS).concat(only('runtime-role', 'app_runtime')),
  },
  ...[
    ['the settings of a job not compared any more', `DROP POLICY publish_as_queue ON ${JOBS}`],
    [
      'the settings of a job compared with nothing',
      `ALTER POLICY publish_as_queue ON ${JOBS} WITH CHECK (true)`,
    ],
    [
      // Beside the other one it would open what that one closes.
      'the settings of a job compared by a permissive policy',
      `DO $$ DECLARE expression text; BEGIN
         SELECT pg_get_expr(polwithcheck, polrelid) INTO expression
           FROM pg_policy WHERE polname = 'publish_as_queue';
         DROP POLICY publish_as_queue ON ${JOBS};
         EXECUTE format('CREATE POLICY publish_as_queue ON ${JOBS} FOR INSERT TO app_runtime
                           WITH CHECK (%s)', expression);
       END $$`,
    ],
  ].map(([name = '', owner = '']): Red => ({
    ...{ name, owner },
    expected: only('policy-exact', JOBS).concat(only('runtime-role', 'app_runtime')),
  })),
  ...[
    ['the length of a job not limited any more', '(octet_length((data)::text) <= 16384)', 'true'],
    ['a longer job allowed', '16384', '16385'],
    [
      'the length of a job measured as it is stored',
      'octet_length((data)::text)',
      'pg_column_size(data)',
    ],
  ].map(([name = '', before = '', after = '']): Red => ({
    name,
    owner: `DO $$ DECLARE expression text; changed text; BEGIN
              SELECT pg_get_expr(polwithcheck, polrelid) INTO expression
                FROM pg_policy WHERE polname = 'publish_as_queue';
              changed := replace(expression, '${before}', '${after}');
              ASSERT changed <> expression;
              EXECUTE format('ALTER POLICY publish_as_queue ON ${JOBS} WITH CHECK (%s)', changed);
            END $$`,
    expected: only('policy-exact', JOBS),
  })),
  {
    name: 'one setting of a job not compared any more',
    owner: `ALTER POLICY publish_as_queue ON ${JOBS} WITH CHECK (EXISTS (
              SELECT FROM pgboss.queue q WHERE q.name = job_common.name
                AND q.policy IS NOT DISTINCT FROM job_common.policy))`,
    expected: only('policy-exact', JOBS),
  },
  {
    name: 'a job taken for the tenant of the transaction, but for any actor',
    owner: `ALTER POLICY publish_own ON ${JOBS} WITH CHECK (
              data ->> 'tenantId' = (SELECT nullif(current_setting('app.tenant_id', true), '')))`,
    expected: only('policy-exact', JOBS),
  },
  {
    name: 'row-level security off on the jobs',
    owner: `ALTER TABLE ${JOBS} DISABLE ROW LEVEL SECURITY`,
    expected: [
      ['rls-enabled', JOBS],
      ['runtime-role', 'app_queue'],
      ['runtime-role', 'app_runtime'],
    ],
  },
  {
    name: 'another clock for the queue',
    owner: `CREATE OR REPLACE FUNCTION pgboss.job_now() RETURNS timestamptz
              LANGUAGE sql STABLE AS 'SELECT now()'`,
    expected: only('exact-definition', 'pgboss.job_now()'),
  },
  {
    name: 'a partition by day in the schema of the queue',
    owner: `CREATE TABLE pgboss.queue_stats_20270101 PARTITION OF pgboss.queue_stats
              FOR VALUES FROM ('2027-01-01') TO ('2027-01-02')`,
    expected: only('library-schema', 'pgboss.queue_stats_20270101'),
  },
  // Of a tenant's rows, whoever they refer to: an action asks no policy and no privilege.
  ...[
    [
      MEMBERS,
      'membership_tenant_fkey',
      '(tenant_id)',
      TENANTS,
      'ON UPDATE CASCADE ON DELETE CASCADE',
    ],
    [MEMBERS, 'membership_user_fkey', '(user_id)', USERS, 'ON DELETE CASCADE ON UPDATE CASCADE'],
    ...[
      'ON DELETE SET NULL (parent_id)',
      'ON DELETE SET DEFAULT (parent_id)',
      'ON DELETE CASCADE',
      'ON UPDATE CASCADE',
    ].map((action) => [
      CHILD,
      'leak_sample_child_parent_fkey',
      '(tenant_id, parent_id)',
      SAMPLE,
      action,
    ]),
  ].map(([source = '', name = '', columns = '', target = '', action = '']): Red => ({
    name: `${name} ${action}`,
    owner: `ALTER TABLE ${source} DROP CONSTRAINT ${name}, ADD CONSTRAINT ${name}
              FOREIGN KEY ${columns} REFERENCES ${target} ${action}`,
    expected: only('fk-cascade', `${source}.${name}`),
  })),
  {
    name: 'a tenant root whose isolation column is not the whole key',
    owner: `ALTER TABLE ${MEMBERS} DROP CONSTRAINT membership_tenant_fkey;
            ALTER TABLE app.org_node DROP CONSTRAINT org_node_tenant_fkey;
            ALTER TABLE app.processed_event DROP CONSTRAINT processed_event_tenant_fkey;
            ALTER TABLE ${EVENTS} DROP CONSTRAINT audit_event_tenant_fkey;
            ALTER TABLE app.entitlement DROP CONSTRAINT entitlement_tenant_fkey;
            ALTER TABLE app.module_state DROP CONSTRAINT module_state_tenant_fkey;
            ALTER TABLE app.role DROP CONSTRAINT role_tenant_fkey;
            ALTER TABLE ${TENANTS} DROP CONSTRAINT tenant_pkey,
              ADD CONSTRAINT tenant_pkey PRIMARY KEY (id, slug)`,
    expected: only('tenant-column', TENANTS),
  },
  {
    name: 'a foreign key to the tenant root from another column than tenant_id',
    owner: `ALTER TABLE ${SAMPLE} ADD COLUMN seller uuid CONSTRAINT sold REFERENCES ${TENANTS} (id)`,
    expected: only('composite-fk', `${SAMPLE}.sold`),
  },
  {
    name: 'a foreign key to the tenant root that was never validated',
    owner: `ALTER TABLE ${SAMPLE} ADD CONSTRAINT owned FOREIGN KEY (tenant_id)
              REFERENCES ${TENANTS} (id) NOT VALID`,
    expected: only('composite-fk', `${SAMPLE}.owned`),
  },
  {
    name: 'the user opener with another body',
    owner: `CREATE OR REPLACE FUNCTION app.open_user_transaction(user_id uuid)
              RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS 'BEGIN END'`,
    expected: only('exact-definition', USER_OPENER),
  },
  {
    name: 'the user opener granted to app_runtime',
    owner: `GRANT EXECUTE ON FUNCTION ${USER_OPENER} TO app_runtime`,
    expected: [
      ['exact-privileges', USER_OPENER],
      ['runtime-role', 'app_auth'],
      ['runtime-role', 'app_runtime'],
    ],
  },
  {
    name: 'no user opener',
    owner: `DROP FUNCTION ${USER_OPENER}`,
    expected: [
      ['exact-privileges', USER_OPENER],
      ['runtime-role', 'app_auth'],
      ['stale-allowlist', USER_OPENER],
    ],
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

const realRoots = await findMigrationRoots(repositoryRoot);
let database: Database;

beforeEach(async () => {
  database = await migratedDatabase([...realRoots, sampleRoot]);
});

afterEach(async () => {
  await database.dispose();
});

describe('the schema', () => {
  it('has no violation and exactly these tenant and global tables', async () => {
    const { tenantTables, globalTables, violations } = await database.audit();
    expect(violations).toEqual([]);
    const byName = (x: { name: string }, y: { name: string }) => x.name.localeCompare(y.name);
    expect(tenantTables.sort(byName)).toEqual([...TABLES].sort(byName));
    expect(globalTables.map(({ schema, name }) => `${schema}.${name}`).sort()).toEqual(
      [
        USERS,
        'app.module',
        'app.permission',
        'migrations.file_hash',
        'migrations.kysely_migration',
        'migrations.kysely_migration_lock',
        PLATFORM,
      ].sort(),
    );
  });

  it('stays green with harmless additions', async () => {
    await database.owner.query(`
      CREATE VIEW app.honest WITH (security_invoker = true) AS SELECT * FROM ${SAMPLE};
      CREATE SEQUENCE app.counter;
      CREATE TYPE app.mood AS ENUM ('calm');
      CREATE TYPE app.pair AS (a int, b int);
      CREATE FUNCTION app.plain() RETURNS int LANGUAGE sql RETURN 1;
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
    expect(tenantTables).toHaveLength(TABLES.length + 2);
  });
});

describe('green: tenant_id and foreign keys', () => {
  it('the canonical default, spelled in any way', async () => {
    await database.owner.query(`
      ALTER TABLE ${SAMPLE} ALTER tenant_id SET DEFAULT ${SETTING};
      ALTER TABLE ${CHILD} ALTER tenant_id
        SET DEFAULT CAST(NULLIF(pg_catalog.current_setting('app.tenant_id', TRUE), '') AS uuid)`);
    expect((await database.audit()).violations).toEqual([]);
  });

  it('a column of a global table that no role is given', async () => {
    await database.owner.query(`ALTER TABLE ${USERS} ADD COLUMN mfa_secret text`);
    expect((await database.audit()).violations).toEqual([]);
    for (const client of Object.values(database.roleClients)) {
      const query = client.query(`SELECT mfa_secret FROM ${USERS}`);
      await expect(query).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('an action that an entry names with its reason, and that one alone', async () => {
    await database.owner.query(
      `ALTER TABLE ${CHILD} ADD CONSTRAINT chain FOREIGN KEY (tenant_id, parent_id)
         REFERENCES ${SAMPLE} (tenant_id, id) ON DELETE CASCADE`,
    );
    const allowed: AllowlistEntry = {
      object: `${CHILD}.chain`,
      exempts: ['fk-cascade'],
      reason: 'the child is a part of its parent',
    };
    expect((await database.audit([...ALLOWLIST, allowed])).violations).toEqual([]);
    await database.owner.query(
      `ALTER TABLE ${CHILD} ADD CONSTRAINT second FOREIGN KEY (tenant_id, parent_id)
         REFERENCES ${SAMPLE} (tenant_id, id) ON DELETE CASCADE`,
    );
    expect(pairs((await database.audit([...ALLOWLIST, allowed])).violations)).toEqual([
      `fk-cascade ${CHILD}.second`,
    ]);
  });

  it.each(['', 'ON DELETE RESTRICT ON UPDATE RESTRICT'])(
    'a composite key with "%s"',
    async (action) => {
      await database.owner.query(
        `ALTER TABLE ${CHILD} ADD CONSTRAINT good FOREIGN KEY (tenant_id, parent_id)
         REFERENCES ${SAMPLE} (tenant_id, id) ${action}`,
      );
      expect((await database.audit()).violations).toEqual([]);
    },
  );

  it('no entry exempts a default or an action', async () => {
    await database.owner.query(`
      ALTER TABLE ${CHILD} ALTER tenant_id SET DEFAULT gen_random_uuid(),
        ADD CONSTRAINT moving FOREIGN KEY (tenant_id, parent_id)
          REFERENCES ${SAMPLE} (tenant_id, id) ON DELETE SET DEFAULT`);
    const privileges = {
      app_runtime: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
      app_auth: [],
      app_queue: [],
    };
    const { violations } = await database.audit([
      ...ALLOWLIST,
      { object: CHILD, exempts: ['tenant-column'], reason: 'x', privileges },
    ]);
    expect(pairs(violations)).toEqual(
      expect.arrayContaining([`fk-action ${CHILD}.moving`, `tenant-column ${CHILD}`]),
    );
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
    expect((await database.audit(ALLOWLIST, TABLES.length)).violations).toEqual([]);
    const { violations } = await database.audit(ALLOWLIST, TABLES.length + 1);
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
  it.each(['plperl', 'pltcl', 'plpython3u'])(
    'the extension %s, even when allowlisted',
    async (extension) => {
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
    },
  );

  it('an allowlisted extension still may not open its functions', async () => {
    await database.owner.query('CREATE EXTENSION pgcrypto SCHEMA app');
    const { violations } = await database.audit([
      ...ALLOWLIST,
      { object: 'pgcrypto', exempts: ['extension'], reason: 'test' },
    ]);
    const found = pairs(violations);
    expect(found).not.toContain('extension pgcrypto');
    expect(violations.find((v) => v.rule === 'extension-function')?.detail).toContain(
      'no extension with functions is supported yet',
    );
    expect(found).toContain('extension-function app.digest(text, text)');
    expect(found).toContain('runtime-grants app.digest(text, text)');
  });

  it('a connection that is not the role it stands for', async () => {
    const { app_runtime, app_auth, app_queue } = database.roleClients;
    const { violations } = await auditCatalog(database.owner, ALLOWLIST, {
      roleClients: { app_runtime: app_auth, app_auth: app_queue, app_queue: app_runtime },
      minTenantTables: 0,
    });
    expect(pairs(violations)).toEqual([
      ...['runtime-role app_auth', 'runtime-role app_queue', 'runtime-role app_runtime'],
    ]);
  });
});

/** The expression PostgreSQL prints for the policy of that name on the sample table. */
async function printed(name: string): Promise<string[]> {
  await database.owner.query('BEGIN; SET LOCAL search_path = pg_catalog, pg_temp');
  const { rows } = await database.owner.query<{ using: string }>(
    `SELECT pg_get_expr(polqual, polrelid) AS using FROM pg_policy
     WHERE polname = $1 AND polrelid = '${SAMPLE}'::regclass`,
    [name],
  );
  await database.owner.query('ROLLBACK');
  return rows.map((row) => row.using);
}

/** The hash an entry pins, as the gate computes it. */
async function definitionOf(signature: string): Promise<string> {
  await database.owner.query('BEGIN; SET LOCAL search_path = pg_catalog, pg_temp');
  const { rows } = await database.owner.query<{ sha256: string }>(
    `SELECT encode(sha256(convert_to(pg_get_functiondef($1::regprocedure), 'UTF8')), 'hex')
       AS sha256`,
    [signature],
  );
  await database.owner.query('ROLLBACK');
  return rows[0]?.sha256 ?? '';
}

/** What a new function of app_owner gives the application roles: nothing. */
const NOBODY = { app_runtime: [], app_auth: [], app_queue: [] };

/** What the default privileges give on a table of schema app. */
const DML = { app_runtime: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'], app_auth: [], app_queue: [] };

/** A table that every tenant sees whole, with no privilege yet, and its entries. */
const globalTable = (name: string) => `
  CREATE TABLE ${name} (id uuid PRIMARY KEY, label text);
  ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;
  ALTER TABLE ${name} FORCE ROW LEVEL SECURITY;
  CREATE POLICY everyone ON ${name} TO app_runtime USING (true);
  REVOKE ALL ON ${name} FROM app_runtime`;
const globalEntries = (
  object: string,
  runtime: string[],
  auth: string[] = [],
): AllowlistEntry[] => [
  {
    object,
    exempts: ['tenant-column', 'policy-exact', 'tenant-index', 'tenant-primary-key'],
    reason: 'test',
    privileges: { app_runtime: runtime, app_auth: auth, app_queue: [] },
    replacement: [
      {
        name: 'everyone',
        roles: ['app_runtime'],
        command: 'ALL',
        permissive: true,
        using: 'true',
        check: null,
      },
    ],
  },
  {
    object: `${object}.${object.replace('app.', '')}_pkey`,
    exempts: ['tenant-unique'],
    reason: 'test',
  },
];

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

  it('rejects a replacement in an entry that does not exempt policy-exact', async () => {
    const stray = entry(SAMPLE, ['rls-forced'], {
      replacement: [
        {
          name: 'sign_in',
          roles: ['app_auth'],
          command: 'SELECT',
          permissive: true,
          using: 'true',
          check: null,
        },
      ],
    });
    await database.owner.query(`ALTER TABLE ${SAMPLE} NO FORCE ROW LEVEL SECURITY`);
    expect(await audit(stray)).toEqual([
      `rls-forced ${SAMPLE}`,
      'runtime-role app_runtime',
      `stale-allowlist ${SAMPLE}`,
    ]);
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
       ALTER TABLE ${SAMPLE} DISABLE ROW LEVEL SECURITY;
       DROP POLICY tenant_isolation ON ${SAMPLE}`,
    );
    const open = entry(SAMPLE, ['policy-exact', 'rls-enabled'], { privileges: DML });
    // Nor does it let the application start on a table without row-level security.
    expect(await audit(open)).toEqual([`rls-forced ${SAMPLE}`, 'runtime-role app_runtime']);
  });

  const GLOBAL_TABLE = `
    ${globalTable('app.plan')};
    GRANT SELECT (id, label) ON app.plan TO app_runtime;
    ALTER TABLE ${SAMPLE} ADD COLUMN plan_id uuid REFERENCES app.plan (id)`;
  const GLOBAL_ENTRIES = globalEntries('app.plan', ['SELECT(id,label)']);

  it('accepts a single-column foreign key to an allowlisted global table', async () => {
    await database.owner.query(GLOBAL_TABLE);
    const { tenantTables, violations } = await database.audit([...ALLOWLIST, ...GLOBAL_ENTRIES]);
    expect(violations).toEqual([]);
    expect(tenantTables).toHaveLength(TABLES.length);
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
      expect(
        await audit(
          entry('app.allowed()', ['definer-function'], {
            privileges: NOBODY,
            sha256: await definitionOf('app.allowed()'),
          }),
        ),
      ).toEqual([]);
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
    expect(
      await audit(
        entry('app.allowed()', ['definer-function'], {
          privileges: NOBODY,
          sha256: await definitionOf('app.allowed()'),
        }),
      ),
    ).toEqual(['definer-function app.allowed()']);
  });

  it('requires an allowlisted SECURITY DEFINER function to list who executes it', async () => {
    await database.owner.query(
      `${definer('app.allowed')}; GRANT EXECUTE ON FUNCTION app.allowed() TO app_runtime`,
    );
    const sha256 = await definitionOf('app.allowed()');
    const listed = (privileges: typeof DML) =>
      entry('app.allowed()', ['definer-function', 'executable-function'], { privileges, sha256 });
    // Not saying who may run it is not acceptable, whoever that is.
    expect(await audit(entry('app.allowed()', ['definer-function'], { sha256 }))).toEqual([
      'definer-function app.allowed()',
      'executable-function app.allowed()',
      'runtime-role app_runtime',
      'stale-allowlist app.allowed()',
    ]);
    expect(await audit(listed(NOBODY))).toEqual([
      'exact-privileges app.allowed()',
      'runtime-role app_runtime',
    ]);
    expect(await audit(listed({ app_runtime: ['EXECUTE'], app_auth: [], app_queue: [] }))).toEqual(
      [],
    );
  });

  it('accepts an ordinary function that app_runtime executes, as it was reviewed', async () => {
    const create = (value: number) =>
      `CREATE OR REPLACE FUNCTION app.plain(int) RETURNS int LANGUAGE sql RETURN ${String(value)}`;
    await database.owner.query(
      `${create(1)}; GRANT EXECUTE ON FUNCTION app.plain(int) TO app_runtime`,
    );
    const signature = 'app.plain(integer)';
    const privileges = { app_runtime: ['EXECUTE'], app_auth: [], app_queue: [] };
    const sha256 = await definitionOf(signature);
    const plain = (more: Partial<AllowlistEntry>) =>
      entry(signature, ['executable-function'], more);
    expect(await audit(plain({ privileges, sha256 }))).toEqual([]);
    await database.owner.query(create(2));
    expect(await audit(plain({ privileges, sha256 }))).toEqual([`exact-definition ${signature}`]);
    // Neither who calls it nor what it does can be left out.
    for (const incomplete of [{ sha256 }, { privileges }]) {
      expect(await audit(plain(incomplete))).toEqual([
        `executable-function ${signature}`,
        'runtime-role app_runtime',
        `stale-allowlist ${signature}`,
      ]);
    }
  });

  it('cannot accept an aggregate that app_runtime executes: there is nothing to pin', async () => {
    await database.owner.query(
      `CREATE AGGREGATE app.total(int) (SFUNC = int4pl, STYPE = int);
       GRANT EXECUTE ON FUNCTION app.total(int) TO app_runtime`,
    );
    const privileges = { app_runtime: ['EXECUTE'], app_auth: [], app_queue: [] };
    const allowed = entry('app.total(integer)', ['executable-function'], {
      privileges,
      sha256: '0'.repeat(64),
    });
    expect(await audit(allowed)).toEqual(['exact-definition app.total(integer)']);
  });

  const OWN_ROWS = `(id = (SELECT nullif(current_setting('app.tenant_id'::text, true), ''::text))::uuid)`;
  const ownRow = (using: string): ReplacementPolicy => ({
    name: 'own_row',
    roles: ['app_runtime'],
    command: 'SELECT',
    permissive: true,
    using,
    check: null,
  });
  const replaced = (using: string) =>
    entry(SAMPLE, ['policy-exact'], { replacement: [ownRow(using)], privileges: DML });
  const OWN_POLICY = `DROP POLICY tenant_isolation ON ${SAMPLE};
    CREATE POLICY own_row ON ${SAMPLE} FOR SELECT TO app_runtime
      USING (id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))`;

  it('accepts exactly the replacement policy', async () => {
    await database.owner.query(OWN_POLICY);
    expect(await audit(replaced((await printed('own_row'))[0] ?? ''))).toEqual([]);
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
    expect(await audit(replaced((await printed('own_row'))[0] ?? ''))).toEqual([
      `policy-exact ${SAMPLE}`,
      'runtime-role app_runtime',
    ]);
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
    expect(await audit(replaced((await printed('own_row'))[0] ?? ''))).toEqual([
      `policy-exact ${SAMPLE}`,
    ]);
  });

  it.each<[string, string, AllowlistEntry]>([
    [
      'a materialized view',
      `CREATE MATERIALIZED VIEW app.cache AS SELECT 1 AS one`,
      entry('app.cache', ['view-invoker'], { privileges: DML }),
    ],
    [
      'a trigger',
      `CREATE FUNCTION app.keep() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END';
       CREATE TRIGGER keep BEFORE UPDATE ON ${SAMPLE} FOR EACH ROW EXECUTE FUNCTION app.keep()`,
      entry(`${SAMPLE}.keep`, ['table-trigger'], {
        trigger: {
          definition:
            `CREATE TRIGGER keep BEFORE UPDATE ON ${SAMPLE} ` +
            'FOR EACH ROW EXECUTE FUNCTION app.keep()',
          sha256: '1690d041a089f09cabc885724ecf7e92b5600411ffc22a5bed28efb7b99b15d8',
        },
      }),
    ],
    [
      'a privilege of app_auth',
      `GRANT SELECT ON ${SAMPLE} TO app_auth`,
      entry(SAMPLE, ['auth-grants'], {
        privileges: { ...DML, app_auth: ['SELECT'] },
      }),
    ],
  ])('accepts %s it names', async (_name, sql, allowed) => {
    await database.owner.query(sql);
    expect(await audit(allowed)).toEqual([]);
  });
});

/** A violation that needs a role of its own; roles are cluster-wide, so it is dropped again. */
async function withRole(attributes: string, work: (role: string) => Promise<void>): Promise<void> {
  const role = `leak_test_${randomBytes(6).toString('hex')}`;
  await database.superuser.query(`CREATE ROLE ${role} ${attributes}`);
  try {
    await work(role);
  } finally {
    await database.superuser.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
  }
}

/** The triggers, privileges and policies of the two audit tables, each broken in one way. */
const triggersOf = (table: string) => [`${table}_append_only`, `${table}_no_truncate`];
const AUDIT_TRIGGERS = ['audit_event', 'platform_audit_event'].flatMap((table) =>
  triggersOf(table).map((name) => `app.${table}.${name}`),
);

describe('the audit tables', () => {
  let changed: Database;
  beforeEach(async () => {
    changed = await migratedDatabase([...realRoots, sampleRoot]);
  });
  afterEach(async () => {
    await changed.dispose();
  });
  const violations = async (allowlist: readonly AllowlistItem[] = ALLOWLIST) =>
    pairs((await changed.audit(allowlist)).violations);

  it.each<[string, string, Expected[]]>([
    ...['UPDATE', 'DELETE'].map((privilege): [string, string, Expected[]] => [
      `${privilege} granted to app_runtime`,
      `GRANT ${privilege} ON ${EVENTS} TO app_runtime`,
      only('exact-privileges', EVENTS),
    ]),
    [
      'INSERT of the time of an event granted again',
      `GRANT INSERT (occurred_at) ON ${EVENTS} TO app_runtime`,
      only('exact-privileges', EVENTS),
    ],
    [
      'INSERT of the actor granted again',
      `GRANT INSERT (actor_id) ON ${EVENTS} TO app_runtime`,
      only('exact-privileges', EVENTS),
    ],
    [
      'INSERT on the whole table',
      `GRANT INSERT ON ${EVENTS} TO app_runtime`,
      only('exact-privileges', EVENTS),
    ],
    [
      'SELECT of the events granted to app_auth',
      `GRANT SELECT ON ${EVENTS} TO app_auth`,
      [
        ['auth-grants', EVENTS],
        ['exact-privileges', EVENTS],
      ],
    ],
    [
      'SELECT of platform events granted to app_auth',
      `GRANT SELECT (id) ON ${PLATFORM} TO app_auth`,
      only('exact-privileges', PLATFORM),
    ],
    [
      'INSERT of platform events granted to app_runtime',
      `GRANT INSERT (id) ON ${PLATFORM} TO app_runtime`,
      only('exact-privileges', PLATFORM),
    ],
    [
      'a policy that lets app_auth read platform events',
      `CREATE POLICY more ON ${PLATFORM} FOR SELECT TO app_auth USING (true)`,
      [
        ['policy-exact', PLATFORM],
        ['runtime-role', 'app_auth'],
      ],
    ],
    [
      'a trigger that is disabled',
      `ALTER TABLE ${EVENTS} DISABLE TRIGGER audit_event_append_only`,
      only('table-trigger', `${EVENTS}.audit_event_append_only`),
    ],
    [
      'a trigger that is gone',
      `DROP TRIGGER platform_audit_event_no_truncate ON ${PLATFORM}`,
      only('stale-allowlist', `${PLATFORM}.platform_audit_event_no_truncate`),
    ],
    [
      'a trigger that no longer covers DELETE',
      `CREATE OR REPLACE TRIGGER audit_event_append_only BEFORE UPDATE ON ${EVENTS}
         FOR EACH ROW EXECUTE FUNCTION ${REFUSE}`,
      only('table-trigger', `${EVENTS}.audit_event_append_only`),
    ],
    [
      'a trigger with a condition',
      `CREATE OR REPLACE TRIGGER audit_event_append_only BEFORE UPDATE OR DELETE ON ${EVENTS}
         FOR EACH ROW WHEN (false) EXECUTE FUNCTION ${REFUSE}`,
      only('table-trigger', `${EVENTS}.audit_event_append_only`),
    ],
    [
      'a trigger function that refuses nothing',
      `CREATE OR REPLACE FUNCTION ${REFUSE} RETURNS trigger LANGUAGE plpgsql
         SECURITY INVOKER SET search_path = '' AS 'BEGIN RETURN OLD; END'`,
      AUDIT_TRIGGERS.map((name): Expected => ['exact-definition', name]),
    ],
    [
      'the trigger function granted to app_runtime',
      `GRANT EXECUTE ON FUNCTION ${REFUSE} TO app_runtime`,
      [
        ['executable-function', REFUSE],
        ['runtime-role', 'app_runtime'],
      ],
    ],
  ])('are red with %s', async (_, sql, expected) => {
    expect(await violations()).toEqual([]);
    await changed.owner.query(sql);
    expect(await violations()).toEqual(expectedPairs(expected));
  });

  it('are red where the open insert policy is on the start-up list alone', async () => {
    const silent = ALLOWLIST.map((item) =>
      'object' in item && item.object === PLATFORM
        ? { ...item, replacement: [] as ReplacementPolicy[] }
        : item,
    );
    expect(await violations(silent)).toContain('runtime-role app_auth');
  });

  it('refuse a trigger entry that pins nothing, and a pin without a trigger', async () => {
    const name = `${EVENTS}.audit_event_append_only`;
    const others = ALLOWLIST.filter((item) => !('object' in item) || item.object !== name);
    const bare: AllowlistEntry = { object: name, exempts: ['table-trigger'], reason: 'test' };
    expect(await violations([...others, bare])).toEqual(
      expectedPairs([
        ['stale-allowlist', name],
        ['table-trigger', name],
      ]),
    );
    const trigger = { definition: 'x', sha256: 'x' };
    const stray: AllowlistEntry = {
      ...{ object: 'app.x', exempts: ['auth-grants'], reason: 'test', trigger },
      privileges: { app_runtime: [], app_auth: [], app_queue: [] },
    };
    expect(await violations([...ALLOWLIST, stray])).toEqual(['stale-allowlist app.x']);
  });
});

const found = async (...entries: AllowlistItem[]) =>
  pairs((await database.audit([...ALLOWLIST, ...entries])).violations);

describe('roles outside the four', () => {
  it('a membership that opens the journal to both application roles', async () => {
    await withRole('NOLOGIN', async (mid) => {
      await database.owner.query(
        `GRANT USAGE ON SCHEMA migrations TO ${mid};
         GRANT SELECT, UPDATE ON migrations.file_hash TO ${mid}`,
      );
      await database.superuser.query(`GRANT ${mid} TO app_runtime, app_auth`);
      // The violation is real: inherited by neither role, and reachable by both.
      const { app_auth } = database.roleClients;
      await app_auth.query(`SET ROLE ${mid}`);
      await expect(app_auth.query('SELECT * FROM migrations.file_hash')).resolves.toBeDefined();
      await app_auth.query('RESET ROLE');
      expect(await found()).toEqual(
        expect.arrayContaining([
          'role-membership app_auth',
          'role-membership app_runtime',
          'unknown-grantee migrations',
          'unknown-grantee migrations.file_hash',
        ]),
      );
    });
  });

  it('a tenant table readable through another role', async () => {
    await withRole('NOLOGIN', async (mid) => {
      await database.owner.query(
        `GRANT USAGE ON SCHEMA app TO ${mid}; GRANT SELECT ON ${SAMPLE} TO ${mid}`,
      );
      await database.superuser.query(`GRANT ${mid} TO app_auth`);
      expect(await found()).toEqual(
        expect.arrayContaining([
          'role-membership app_auth',
          'unknown-grantee app',
          `unknown-grantee ${SAMPLE}`,
        ]),
      );
    });
  });

  it('a new login role with BYPASSRLS and a grant on a tenant table', async () => {
    await withRole('LOGIN BYPASSRLS', async (other) => {
      await database.owner.query(`GRANT SELECT ON ${SAMPLE} TO ${other}`);
      expect(await found()).toEqual([`unknown-grantee ${SAMPLE}`, `unknown-role ${other}`]);
    });
  });

  it('a role that only owns something', async () => {
    await withRole('NOLOGIN', async (other) => {
      await database.superuser.query(
        `CREATE TYPE app.mood AS ENUM (); ALTER TYPE app.mood OWNER TO ${other}`,
      );
      expect(await found()).toEqual([`unknown-role ${other}`]);
    });
  });

  it('a default privilege for another role', async () => {
    await withRole('NOLOGIN', async (other) => {
      await database.owner.query(
        `ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA app GRANT SELECT ON TABLES TO ${other}`,
      );
      expect(await found()).toEqual(['default-privileges app_owner']);
    });
  });

  it.each(['pg_monitor', 'pg_read_all_stats'])('a grant to %s', async (predefined) => {
    await database.owner.query(`GRANT SELECT ON ${SAMPLE} TO ${predefined}`);
    expect(await found()).toEqual([`unknown-grantee ${SAMPLE}`]);
  });
});

describe('app_owner', () => {
  it.each([
    ['CREATEROLE', 'ALTER ROLE app_owner CREATEROLE', 'ALTER ROLE app_owner NOCREATEROLE'],
    [
      'a predefined role',
      'GRANT pg_write_all_data TO app_owner',
      'REVOKE pg_write_all_data FROM app_owner',
    ],
  ])('must not have %s', async (_name, give, take) => {
    await database.superuser.query(give);
    try {
      expect(await found()).toContain('runtime-role app_owner');
    } finally {
      await database.superuser.query(take);
    }
  });

  // Changing app_owner itself would break every other test run: the role rows are rewritten.
  const auditedWith = async (rewrite: (rows: Record<string, unknown>[]) => unknown[]) => {
    const client = {
      query: async (text: string, values?: unknown[]) => {
        const { rows } = await database.owner.query<Record<string, unknown>>(text, values);
        return { rows: text.includes('AS attributes') ? rewrite(rows) : rows };
      },
    };
    const { violations } = await auditCatalog(client, ALLOWLIST, {
      roleClients: database.roleClients,
      minTenantTables: 0,
    });
    return violations;
  };

  it('must exist', async () => {
    const violations = await auditedWith((rows) => rows.filter((r) => r['role'] !== 'app_owner'));
    expect(violations).toEqual([
      { rule: 'runtime-role', object: 'app_owner', detail: 'role not found' },
    ]);
  });

  it.each(['SUPERUSER', 'BYPASSRLS'])('must not be %s', async (attribute) => {
    const violations = await auditedWith((rows) =>
      rows.map((r) => (r['role'] === 'app_owner' ? { ...r, attributes: [attribute] } : r)),
    );
    expect(violations).toEqual([
      { rule: 'runtime-role', object: 'app_owner', detail: `has ${attribute}` },
    ]);
  });
});

describe('objects outside the schemas', () => {
  it('a subscription', async () => {
    await database.superuser.query(
      `CREATE SUBSCRIPTION incoming CONNECTION 'dbname=nowhere' PUBLICATION p
       WITH (connect = false)`,
    );
    try {
      expect(await found()).toEqual(['subscription incoming']);
      expect(
        await found({ object: 'incoming', exempts: ['subscription'], reason: 'test' }),
      ).toEqual([]);
    } finally {
      // A database with a subscription cannot be dropped.
      await database.superuser.query('ALTER SUBSCRIPTION incoming SET (slot_name = NONE)');
      await database.superuser.query('DROP SUBSCRIPTION incoming');
    }
  });

  it('accepts a publication it names', async () => {
    await database.owner.query(`CREATE PUBLICATION everything FOR TABLE ${SAMPLE}`);
    expect(await found({ object: 'everything', exempts: ['publication'], reason: 'test' })).toEqual(
      [],
    );
  });
});

describe('an allowlisted table', () => {
  const lookup = (...privileges: string[]) => globalEntries('app.lookup', privileges);
  const LOOKUP = globalTable('app.lookup');
  const READ = 'SELECT(id,label)';

  it('is not writable by every tenant just because it is listed', async () => {
    await database.owner.query(
      `${LOOKUP}; GRANT SELECT (id, label), INSERT, UPDATE, DELETE ON app.lookup TO app_runtime`,
    );
    expect(await found(...lookup(READ))).toEqual(['exact-privileges app.lookup']);
    await database.owner.query(`REVOKE INSERT, UPDATE, DELETE ON app.lookup FROM app_runtime`);
    expect(await found(...lookup(READ))).toEqual([]);
  });

  it('may be written when the entry says so', async () => {
    await database.owner.query(
      `${LOOKUP}; GRANT SELECT (id, label), INSERT (id, label), UPDATE (label), DELETE
         ON app.lookup TO app_runtime`,
    );
    const written = ['INSERT(id,label)', 'UPDATE(label)', 'DELETE'];
    expect(await found(...lookup(READ, ...written))).toEqual([]);
  });

  it('must hold what the entry lists, not less', async () => {
    await database.owner.query(LOOKUP);
    expect(await found(...lookup(READ))).toEqual(['exact-privileges app.lookup']);
  });

  it('lists column privileges column by column', async () => {
    await database.owner.query(
      `${LOOKUP}; GRANT SELECT (label, id), UPDATE (label) ON app.lookup TO app_runtime`,
    );
    expect(await found(...lookup('SELECT(label, id)', 'UPDATE(label)'))).toEqual([]);
    expect(await found(...lookup('SELECT(id)', 'UPDATE(label)'))).toEqual([
      'exact-privileges app.lookup',
    ]);
  });

  // The entry frees nothing, so that a column added later can never be open by default.
  it.each(['SELECT', 'INSERT', 'UPDATE'])('may not be given %s as a whole', async (privilege) => {
    await database.owner.query(`${LOOKUP}; GRANT ${privilege} ON app.lookup TO app_runtime`);
    const [entry] = lookup(privilege);
    const { violations } = await database.audit([...ALLOWLIST, ...lookup(privilege)]);
    expect(violations).toContainEqual({
      rule: 'stale-allowlist',
      object: entry?.object,
      detail: `${privilege} on a global table must list its columns`,
    });
    expect(pairs(violations)).toContain('tenant-column app.lookup');
  });

  it('gives app_auth only the columns its auth-grants entry names', async () => {
    const entry: AllowlistEntry = {
      object: SAMPLE,
      exempts: ['auth-grants'],
      reason: 'reads id only',
      privileges: { ...DML, app_auth: ['SELECT(id)'] },
    };
    await database.owner.query(`GRANT SELECT (id) ON ${SAMPLE} TO app_auth`);
    expect(await found(entry)).toEqual([]);
    await database.owner.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${SAMPLE} TO app_auth`);
    expect(await found(entry)).toEqual([`exact-privileges ${SAMPLE}`]);
  });

  it.each([
    'tenant-column',
    'policy-exact',
    'rls-enabled',
    'view-invoker',
    'auth-grants',
    'definer-function',
  ] as const)('is rejected when it exempts %s without listing privileges', async (rule) => {
    const exempts: AllowlistEntry['exempts'] =
      rule === 'policy-exact' ? ['policy-exact', 'rls-enabled'] : [rule];
    expect(await found({ object: 'app.gone', exempts, reason: 'test' })).toEqual([
      'stale-allowlist app.gone',
    ]);
  });

  it.each([
    ['a privilege of one role left out', { app_runtime: [] }],
    ['a privilege no entry can list', { app_runtime: ['TRUNCATE'], app_auth: [], app_queue: [] }],
  ])('is rejected with %s', async (_name, privileges) => {
    const entry = { object: 'app.gone', exempts: ['auth-grants'], reason: 'test', privileges };
    expect(await found(entry as unknown as AllowlistEntry)).toEqual(['stale-allowlist app.gone']);
  });
});

describe('an isolation column', () => {
  const root = ALLOWLIST.find(
    (item): item is AllowlistEntry => 'object' in item && item.object === TENANTS,
  );
  const rest = ALLOWLIST.filter((item) => item !== root);
  it.each<[string, Partial<AllowlistEntry>, string[]]>([
    ['is accepted as it is', {}, []],
    [
      'must be the key',
      { isolation: 'slug' },
      [`composite-fk ${MEMBERS}.membership_tenant_fkey`, `tenant-column ${TENANTS}`],
    ],
    ['is not tenant_id', { isolation: 'tenant_id' }, [`stale-allowlist ${TENANTS}`]],
    [
      'needs tenant-column in exempts',
      { exempts: ['policy-exact', 'auth-grants'] },
      [`stale-allowlist ${TENANTS}`],
    ],
  ])('%s', async (_name, change, expected) => {
    if (!root) throw new Error('no entry for the tenant root');
    const { violations } = await database.audit([...rest, { ...root, ...change }]);
    expect(pairs(violations)).toEqual(expect.arrayContaining(expected));
    if (expected.length === 0) expect(violations).toEqual([]);
  });

  it('makes the table a tenant table; without it the table is global', async () => {
    if (!root) throw new Error('no entry for the tenant root');
    const { isolation, ...global } = root;
    expect(isolation).toBe('id');
    // As a global table it would have to list the columns.
    const privileges = { app_runtime: ['SELECT(id)'], app_auth: [], app_queue: [] };
    const { tenantTables, globalTables } = await database.audit([
      ...rest,
      { ...global, privileges },
    ]);
    expect(tenantTables).toHaveLength(TABLES.length - 1);
    expect(globalTables.map(({ name }) => name)).toContain('tenant');
  });
});

describe('the table of a person', () => {
  const own = ALLOWLIST.find(
    (item): item is AllowlistEntry => 'object' in item && item.object === ACTIVE,
  );
  const rest = ALLOWLIST.filter((item) => item !== own);
  const audited = async (change: Partial<AllowlistEntry>) => {
    if (!own) throw new Error('no entry for the active tenant');
    return database.audit([...rest, { ...own, ...change }]);
  };

  it('is neither a tenant table nor a global one', async () => {
    const { tenantTables, globalTables, personTables, violations } = await audited({});
    expect(violations).toEqual([]);
    expect(personTables).toEqual([
      { schema: 'app', name: 'active_tenant', personColumn: 'user_id' },
    ]);
    const others = [...tenantTables, ...globalTables].map(({ name }) => name);
    expect(others).not.toContain('active_tenant');
  });

  it('is a tenant table, to be tried as one, without the word of its entry', async () => {
    if (!own) throw new Error('no entry for the active tenant');
    const { person, ...ordinary } = own;
    expect(person).toBe('user_id');
    const { tenantTables, personTables } = await database.audit([...rest, ordinary]);
    expect(personTables).toEqual([]);
    expect(tenantTables.map(({ name }) => name)).toContain('active_tenant');
  });

  it.each<[string, () => Partial<AllowlistEntry>, string]>([
    [
      'with a privilege for app_runtime',
      () => ({
        privileges: { app_runtime: ['SELECT(session_ref)'], app_auth: [], app_queue: [] },
      }),
      'app_runtime has nothing',
    ],
    [
      'with a privilege for app_queue',
      () => ({
        privileges: { app_runtime: [], app_auth: [], app_queue: ['SELECT(session_ref)'] },
      }),
      'app_queue has nothing',
    ],
    [
      'with a policy for app_runtime',
      () => ({
        replacement: (own?.replacement ?? []).map((policy) => ({
          ...policy,
          roles: ['app_auth', 'app_runtime'],
        })),
      }),
      'for app_auth alone',
    ],
    ['without a tenant_id', () => ({ exempts: ['tenant-column', 'policy-exact'] }), 'is global'],
    ...['nope', 'tenant_id', 'session_ref', ''].map((person): [string, () => object, string] => [
      `with the person column "${person}", which its policy does not name`,
      () => ({ person }),
      'compare its person column',
    ]),
  ])('is not accepted %s', async (_, change, detail) => {
    const { violations } = await audited(change());
    const stale = violations.find(({ rule }) => rule === 'stale-allowlist');
    expect(stale?.object).toBe(ACTIVE);
    expect(stale?.detail).toContain(detail);
  });
});

describe('the column that says whose a row is', () => {
  it.each<[string, string]>([
    ['may be NULL', 'ALTER COLUMN user_id DROP NOT NULL'],
    [
      'may have been NULL before its constraint',
      `ALTER COLUMN user_id DROP NOT NULL,
         ADD CONSTRAINT whose NOT NULL user_id NOT VALID`,
    ],
  ])('is refused where it %s', async (_, change) => {
    await database.owner.query(`ALTER TABLE ${ACTIVE} ${change}`);
    expect(pairs((await database.audit()).violations)).toEqual([`tenant-column ${ACTIVE}`]);
  });

  it('is refused where the table has none of that name', async () => {
    const items = ALLOWLIST.map((item) =>
      'object' in item && item.object === ACTIVE
        ? {
            ...item,
            person: 'nope',
            replacement: (item.replacement ?? []).map((policy) => ({
              ...policy,
              ...{ using: personCondition('nope'), check: personCondition('nope') },
            })),
          }
        : item,
    );
    expect(pairs((await database.audit(items)).violations)).toEqual([
      ...[`policy-exact ${ACTIVE}`, `tenant-column ${ACTIVE}`],
    ]);
  });
});

describe('replacement policies', () => {
  const tenantPolicy = async (): Promise<ReplacementPolicy> => {
    const [using] = await printed('tenant_isolation');
    return {
      name: 'tenant_isolation',
      roles: ['app_runtime'],
      command: 'ALL',
      permissive: true,
      using: using ?? null,
      check: using ?? null,
    };
  };
  const signIn: ReplacementPolicy = {
    name: 'sign_in',
    roles: ['app_auth'],
    command: 'SELECT',
    permissive: true,
    using: 'true',
    check: null,
  };
  const entry = (replacement: ReplacementPolicy[]): AllowlistEntry => ({
    object: SAMPLE,
    exempts: ['policy-exact'],
    reason: 'test',
    replacement,
    privileges: DML,
  });
  const SIGN_IN = `CREATE POLICY sign_in ON ${SAMPLE} FOR SELECT TO app_auth USING (true)`;

  it('cannot be left out: a bare exemption does not open the table', async () => {
    await database.owner.query(policy('TO app_runtime, app_auth USING (true) WITH CHECK (true)'));
    const bare: AllowlistEntry = {
      object: SAMPLE,
      exempts: ['policy-exact'],
      reason: 'test',
      privileges: DML,
    };
    expect(await found(bare)).toEqual([
      `policy-exact ${SAMPLE}`,
      'runtime-role app_runtime',
      `stale-allowlist ${SAMPLE}`,
    ]);
  });

  it('accepts exactly the listed set of two', async () => {
    await database.owner.query(SIGN_IN);
    expect(await found(entry([await tenantPolicy(), signIn]))).toEqual([]);
  });

  it.each<[string, (tenant: ReplacementPolicy) => ReplacementPolicy[]]>([
    ['one of the listed policies is missing', (tenant) => [tenant, signIn]],
    ['a policy is not listed', () => [signIn]],
  ])('rejects the table when %s', async (name, list) => {
    if (name === 'a policy is not listed') await database.owner.query(SIGN_IN);
    expect(await found(entry(list(await tenantPolicy())))).toEqual([`policy-exact ${SAMPLE}`]);
  });

  it('tells a restrictive policy from a permissive one', async () => {
    await database.owner.query(SIGN_IN.replace('FOR SELECT', 'AS RESTRICTIVE FOR SELECT'));
    const tenant = await tenantPolicy();
    expect(await found(entry([tenant, signIn]))).toEqual([`policy-exact ${SAMPLE}`]);
    expect(await found(entry([tenant, { ...signIn, permissive: false }]))).toEqual([]);
  });

  const VISIBLE = `
    CREATE FUNCTION app.helper(uuid) RETURNS boolean LANGUAGE sql RETURN $1 IS NOT NULL;
    CREATE FUNCTION app.visible(uuid) RETURNS boolean LANGUAGE sql RETURN app.helper($1);
    DROP POLICY tenant_isolation ON ${SAMPLE};
    CREATE POLICY own_row ON ${SAMPLE} FOR SELECT TO app_runtime USING (app.visible(id))`;

  const pin = async (signature: string) => ({
    object: `function ${signature}`,
    sha256: await definitionOf(signature),
  });
  const pinned = async () =>
    entry([
      {
        name: 'own_row',
        roles: ['app_runtime'],
        command: 'SELECT',
        permissive: true,
        using: 'app.visible(id)',
        check: null,
        code: [await pin('app.visible(uuid)'), await pin('app.helper(uuid)')],
      },
    ]);

  it('accepts a function and its helper pinned by definition', async () => {
    await database.owner.query(VISIBLE);
    expect(await found(await pinned())).toEqual([]);
  });

  it.each(['visible', 'helper'])('rejects it once the body of %s changes', async (name) => {
    await database.owner.query(VISIBLE);
    const allowed = await pinned();
    await database.owner.query(
      `CREATE OR REPLACE FUNCTION app.${name}(uuid) RETURNS boolean LANGUAGE sql RETURN true`,
    );
    expect(await found(allowed)).toEqual([`policy-exact ${SAMPLE}`]);
  });

  it('rejects a function whose body hides what it calls', async () => {
    await database.owner.query(VISIBLE.replace('RETURN app.helper($1)', "AS 'SELECT true'"));
    const allowed = await pinned();
    const [replacement] = allowed.replacement ?? [];
    const code = [await pin('app.visible(uuid)')];
    expect(replacement).toBeDefined();
    if (!replacement) return;
    expect(await found(entry([{ ...replacement, code }]))).toEqual([`policy-exact ${SAMPLE}`]);
  });
});

describe('a library schema', () => {
  const QUEUE = `
    CREATE SCHEMA queue;
    CREATE TABLE queue.job (id uuid, created date, PRIMARY KEY (id, created))
      PARTITION BY RANGE (created);
    CREATE TABLE queue.job_20261222 PARTITION OF queue.job
      FOR VALUES FROM ('2026-12-22') TO ('2026-12-23');
    CREATE TABLE queue.version (number int PRIMARY KEY);
    CREATE SEQUENCE queue.ids;
    CREATE VIEW queue.waiting AS SELECT id FROM queue.job;
    CREATE FUNCTION queue.size() RETURNS bigint LANGUAGE sql RETURN 1;
    GRANT USAGE ON SCHEMA queue TO app_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON queue.job, queue.version, queue.waiting TO app_runtime;
    GRANT USAGE ON SEQUENCE queue.ids TO app_runtime`;
  const library: LibrarySchemaEntry = {
    kind: 'library-schema',
    schema: 'queue',
    reason: 'test',
    tables: DML,
    sequences: { app_runtime: ['USAGE'], app_auth: [], app_queue: [] },
  };

  beforeEach(async () => {
    await database.owner.query(QUEUE);
  });

  it('is an unknown schema without an entry', async () => {
    expect(await found()).toContain('unknown-schema queue');
  });

  it('is accepted with exact privileges, date-named partition included', async () => {
    const { tenantTables, violations } = await database.audit([...ALLOWLIST, library]);
    expect(violations).toEqual([]);
    expect(tenantTables).toHaveLength(TABLES.length);
  });

  it.each<[string, string, string[]]>([
    [
      'a SECURITY DEFINER function',
      definer('queue.escalate'),
      ['definer-function queue.escalate()'],
    ],
    [
      'a grant to PUBLIC',
      'GRANT SELECT ON queue.version TO PUBLIC',
      ['exact-privileges queue.version', 'runtime-grants queue.version'],
    ],
    [
      'a privilege beyond the listed ones',
      'GRANT SELECT ON queue.version TO app_auth',
      ['exact-privileges queue.version'],
    ],
    [
      'a listed privilege that is missing',
      'REVOKE DELETE ON queue.version FROM app_runtime',
      ['exact-privileges queue.version'],
    ],
    [
      'more than listed on a partition',
      'GRANT SELECT ON queue.job_20261222 TO app_auth',
      ['exact-privileges queue.job_20261222'],
    ],
    [
      'a sequence without the listed USAGE',
      'REVOKE USAGE ON SEQUENCE queue.ids FROM app_runtime',
      ['exact-privileges queue.ids'],
    ],
    [
      'a view over another schema',
      `CREATE VIEW queue.peek WITH (security_invoker = true) AS SELECT id FROM ${SAMPLE};
       GRANT SELECT, INSERT, UPDATE, DELETE ON queue.peek TO app_runtime`,
      ['library-schema queue.peek'],
    ],
    [
      'a foreign key into a tenant table',
      `ALTER TABLE queue.version ADD COLUMN tenant uuid, ADD COLUMN sample uuid,
         ADD CONSTRAINT into_app FOREIGN KEY (tenant, sample) REFERENCES ${SAMPLE} (tenant_id, id)`,
      ['library-schema queue.version.into_app'],
    ],
    [
      'a foreign key from schema app into it',
      `ALTER TABLE ${SAMPLE} ADD COLUMN job int,
         ADD CONSTRAINT into_queue FOREIGN KEY (job) REFERENCES queue.version (number)`,
      [`library-schema ${SAMPLE}.into_queue`],
    ],
    [
      'a table with tenant_id',
      `CREATE TABLE queue.customer (tenant_id uuid NOT NULL, id uuid NOT NULL);
       GRANT SELECT, INSERT, UPDATE, DELETE ON queue.customer TO app_runtime`,
      ['library-schema queue.customer'],
    ],
    [
      'a composite type with tenant_id',
      'CREATE TYPE queue.envelope AS (tenant_id uuid, body text)',
      ['library-schema queue.envelope'],
    ],
  ])('rejects %s', async (_name, sql, expected) => {
    await database.owner.query(sql);
    expect(await found(library)).toEqual(expected);
  });

  const EVENTS = `
    CREATE TABLE app.events (tenant_id uuid NOT NULL, id uuid NOT NULL,
      PRIMARY KEY (tenant_id, id)) PARTITION BY HASH (tenant_id);
    ALTER TABLE app.events ENABLE ROW LEVEL SECURITY;
    ALTER TABLE app.events FORCE ROW LEVEL SECURITY;
    CREATE POLICY tenant_isolation ON app.events FOR ALL TO app_runtime
      USING (${TENANT}) WITH CHECK (${TENANT});
    CREATE TABLE queue.events_0 PARTITION OF app.events
      FOR VALUES WITH (MODULUS 1, REMAINDER 0)`;

  it('rejects a partition of a tenant table placed in it', async () => {
    await database.owner.query(
      `${EVENTS}; GRANT SELECT, INSERT, UPDATE, DELETE ON queue.events_0 TO app_runtime`,
    );
    // The violation is real: the parent hides the row without a tenant, the partition does not.
    const runtime = database.roleClients.app_runtime;
    await runtime.query(
      `BEGIN;
       SET LOCAL app.tenant_id = '00000000-0000-4000-8000-000000000001';
       INSERT INTO app.events VALUES
         ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002');
       COMMIT`,
    );
    expect((await runtime.query('SELECT * FROM app.events')).rows).toHaveLength(0);
    expect((await runtime.query('SELECT * FROM queue.events_0')).rows).toHaveLength(1);
    expect(await found(library)).toEqual([
      'library-schema queue.events_0',
      'unknown-relation queue.events_0',
    ]);
  });

  it('rejects a partitioned partition of a tenant table placed in it', async () => {
    await database.owner.query(`${EVENTS} PARTITION BY HASH (id)`);
    expect(await found(library)).toContain('unknown-relation queue.events_0');
  });

  it('rejects an object owned by another role', async () => {
    await database.superuser.query('ALTER TABLE queue.version OWNER TO postgres');
    expect(await found(library)).toEqual(['owner queue.version']);
  });

  it('does not weaken schema app', async () => {
    await database.owner.query('CREATE TABLE app.bare (id uuid)');
    expect(await found(library)).toContain('rls-enabled app.bare');
  });

  it.each(['app', 'public', 'migrations', 'pg_catalog', 'information_schema', 'que*'])(
    'cannot be %s',
    async (schema) => {
      expect(await found(library, { ...library, schema })).toEqual([`stale-allowlist ${schema}`]);
    },
  );

  it('is stale when the schema is not there', async () => {
    expect(await found(library, { ...library, schema: 'gone' })).toEqual(['stale-allowlist gone']);
  });
});

describe('the schema of the authentication library', () => {
  const ROLE = 'runtime-role app_runtime';
  const open = `FOR ALL TO app_auth USING (true) WITH CHECK (true)`;

  // The real entry on the real migration: green in `the migrated schema` and before every case here.
  it.each<[string, string, string[]]>([
    [
      'a look into the schema for app_runtime',
      'GRANT USAGE ON SCHEMA auth TO app_runtime',
      ['exact-privileges auth', ROLE],
    ],
    ...['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'SELECT ("id")'].map(
      (privilege): [string, string, string[]] => [
        `${privilege} for app_runtime`,
        `GRANT ${privilege} ON auth.session TO app_runtime`,
        ['exact-privileges auth.session', ROLE],
      ],
    ),
    [
      'a grant to PUBLIC',
      'GRANT SELECT ON auth.account TO PUBLIC',
      [
        ...['exact-privileges auth.account', 'runtime-grants auth.account'],
        ...['runtime-role app_queue', ROLE],
      ],
    ],
    [
      'TRUNCATE for app_auth',
      'GRANT TRUNCATE ON auth.session TO app_auth',
      ['runtime-grants auth.session'],
    ],
    [
      'another column of a session that app_auth may change',
      'GRANT UPDATE ("expiresAt") ON auth.session TO app_auth',
      ['exact-privileges auth.session'],
    ],
    [
      'a password that app_auth may change',
      'GRANT UPDATE ON auth.account TO app_auth',
      ['exact-privileges auth.account'],
    ],
    [
      'a table that app_auth has no use for',
      'GRANT SELECT ON auth.verification TO app_auth',
      ['exact-privileges auth.verification'],
    ],
    [
      'a missing privilege',
      'REVOKE DELETE ON auth.session FROM app_auth',
      ['exact-privileges auth.session'],
    ],
    ['a SECURITY DEFINER function', definer('auth.escalate'), ['definer-function auth.escalate()']],
    [
      'an extra table',
      'CREATE TABLE auth.organization (id text PRIMARY KEY)',
      ['library-schema auth.organization'],
    ],
    [
      'a view',
      'CREATE VIEW auth.people WITH (security_invoker = true) AS SELECT "email" FROM auth."user"',
      ['library-schema auth.people'],
    ],
    ['a missing table', 'DROP TABLE auth.verification', ['library-schema auth.verification']],
    [
      'row-level security switched off',
      'ALTER TABLE auth.session DISABLE ROW LEVEL SECURITY',
      ['rls-enabled auth.session'],
    ],
    [
      'row-level security that spares the owner',
      'ALTER TABLE auth."user" NO FORCE ROW LEVEL SECURITY',
      ['rls-forced auth."user"'],
    ],
    [
      'a policy for another role',
      'ALTER POLICY pre_login ON auth.session TO app_auth, app_runtime',
      ['policy-exact auth.session'],
    ],
    [
      'a policy where none is listed',
      `CREATE POLICY pre_login ON auth.verification ${open}`,
      ['policy-exact auth.verification'],
    ],
    ['a missing policy', 'DROP POLICY pre_login ON auth.account', ['policy-exact auth.account']],
  ])('rejects %s', async (_name, sql, expected) => {
    expect(await found()).toEqual([]);
    await database.owner.query(sql);
    expect(await found()).toEqual([...expected].sort());
  });

  it('is an unknown schema without its entry, and no entry may be empty or name a table twice', async () => {
    const isAuth = (item: AllowlistItem) => 'kind' in item && item.schema === 'auth';
    const rest = ALLOWLIST.filter((item) => !isAuth(item));
    const real = ALLOWLIST.find(isAuth);
    const audited = async (tables?: LibrarySchemaEntry['tables']) =>
      pairs(
        (await database.audit([...rest, ...(real && tables ? [{ ...real, tables }] : [])]))
          .violations,
      );
    expect(await audited()).toContain('unknown-schema auth');
    const tables =
      real && 'kind' in real && 'map' in real.tables ? real.tables.map((table) => table) : [];
    expect(tables).toHaveLength(4);
    expect(await audited(tables)).toEqual([]);
    for (const wrong of [[], [...tables, ...tables.slice(0, 1)]]) {
      expect(await audited(wrong)).toContain('stale-allowlist auth');
    }
  });
});

/** The application cannot license itself: only the operator's policies write, one tenant each. */
describe('the licence table', () => {
  const LICENCE = 'app.entitlement';
  let changed: Database;
  beforeEach(async () => {
    changed = await migratedDatabase([...realRoots, sampleRoot]);
  });
  afterEach(async () => {
    await changed.dispose();
  });

  it.each<[string, string, Expected[]]>([
    [
      'INSERT granted to app_runtime again',
      `GRANT INSERT ON ${LICENCE} TO app_runtime`,
      only('exact-privileges', LICENCE),
    ],
    [
      'UPDATE of the end granted to app_runtime again',
      `GRANT UPDATE (valid_to) ON ${LICENCE} TO app_runtime`,
      only('exact-privileges', LICENCE),
    ],
    [
      "the operator's policy opened to every tenant",
      `ALTER POLICY operator_read ON ${LICENCE} USING (true)`,
      only('policy-exact', LICENCE),
    ],
    [
      "the operator's event no longer in its name",
      `ALTER POLICY operator_record ON ${EVENTS}
         WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))`,
      only('policy-exact', EVENTS),
    ],
    [
      "the operator's name no longer reserved",
      `DROP POLICY operator_name_reserved ON ${EVENTS}`,
      only('policy-exact', EVENTS),
    ],
  ])('is red for %s', async (_, statement, expected) => {
    await changed.owner.query(statement);
    expect(pairs((await changed.audit(ALLOWLIST)).violations)).toEqual(expectedPairs(expected));
  });
});
