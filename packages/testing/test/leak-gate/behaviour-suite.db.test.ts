/** The behaviour suite against wrong input: it must refuse whatever would prove nothing. */
import type { ScratchDb } from '@aibos/db/test-support';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runPolicyBehaviour } from '../../src/leak-gate/behaviour.ts';
import {
  globalFactories,
  preLoginFactories,
  appendOnlyFactories,
  personFactories,
  registerGlobalFactory,
  registerPersonFactory,
  registerPreLoginFactory,
  registerRowFactory,
  rowFactories,
  type GlobalFactory,
  type NewRow,
  type PreLoginFactory,
  type RowFactory,
  type SharedRows,
} from '../../src/leak-gate/rows.ts';
import {
  runGlobalBehaviour,
  runPreLoginBehaviour,
  type SharedOptions,
} from '../../src/leak-gate/shared.ts';
import {
  createTemplate,
  extraRoots,
  openCopy,
  openPath,
  transactions,
  type Copy,
} from './behaviour-database.ts';

const SAMPLE = 'app.leak_sample';

let template: ScratchDb;
let copy: Copy;

beforeAll(async () => {
  template = await createTemplate();
  copy = await openCopy(template);
});

afterAll(async () => {
  await copy.dispose();
  await template.drop();
});

/** The findings for the sample table with this factory, as `check: detail`. */
async function withFactory(factory: RowFactory): Promise<string[]> {
  const options = await copy.options(SAMPLE);
  const factories = new Map([...rowFactories, [SAMPLE, factory]]);
  const { findings } = await runPolicyBehaviour({ ...options, factories });
  return findings.map((finding) => `${finding.kind} ${finding.check}: ${finding.detail}`);
}

const row = (values: object = {}, change = { column: 'note', value: 'after' }): NewRow => ({
  values: { id: randomUUID(), code: randomUUID(), note: 'before', ...values },
  change,
});
const always = (make: () => NewRow): RowFactory => ({ row: () => Promise.resolve(make()) });

describe('the behaviour suite', () => {
  it('fails when there is no table to check', async () => {
    const options = await copy.options();
    const result = await runPolicyBehaviour({ ...options, tables: [], factories: new Map() });
    expect(result.checked).toEqual([]);
    expect(result.findings.map((finding) => finding.check)).toEqual(['nothing-checked']);
  });

  // Three tables and not every one: what is tested is how the suite takes its factories, and the
  // time of a test must not grow with the schema. The gate judges every table (behaviour.db.test.ts).
  const few = async () => {
    const names = [SAMPLE, `${SAMPLE}_child`, 'app.tenant'];
    const options = await copy.options();
    const tables = options.tables.filter((ref) => names.includes(`${ref.schema}.${ref.name}`));
    expect(tables).toHaveLength(names.length);
    const factories = new Map([...rowFactories].filter(([name]) => names.includes(name)));
    return { ...options, tables, factories };
  };

  it('fails for a tenant table without a row factory, and checks the others', async () => {
    const options = await few();
    const factories = new Map([...options.factories].filter(([name]) => name !== SAMPLE));
    const { checked, findings } = await runPolicyBehaviour({ ...options, factories });
    expect(findings.map((f) => `${f.check} ${f.table}`)).toEqual([`missing-factory ${SAMPLE}`]);
    expect(checked).not.toContain(SAMPLE);
    expect(checked.length).toBe(options.tables.length - 1);
  });

  it('fails for a row factory of a table that does not exist', async () => {
    const options = await few();
    const factories = new Map([...options.factories, ['app.gone', always(row)]]);
    const { findings } = await runPolicyBehaviour({ ...options, factories });
    expect(findings.map((f) => `${f.check} ${f.table}`)).toEqual(['stale-factory app.gone']);
  });

  it('refuses a second row factory for a table', () => {
    expect(() => {
      registerRowFactory(SAMPLE, always(row));
    }).toThrow('Two row factories for app.leak_sample');
  });

  it('accepts the factory the cases below spoil', async () => {
    expect(await withFactory(always(row))).toEqual([]);
  });

  const fixed = randomUUID();
  it.each<[string, () => NewRow, RegExp]>([
    ['names tenant_id', () => row({ tenant_id: randomUUID() }), /names tenant_id/],
    ['moves the row', () => row({}, { column: 'tenant_id', value: fixed }), /names tenant_id/],
    ['gives no key', () => row({ id: undefined }), /lacks a primary key column \(id\)/],
    ['changes the key', () => row({}, { column: 'id', value: fixed }), /changes a primary key/],
    ['changes nothing', () => row({}, { column: 'note', value: 'before' }), /changes nothing/],
    ['repeats a key', () => row({ id: fixed }), /cannot insert its own row: duplicate key/],
  ])('refuses a factory that %s', async (_, make, message) => {
    const findings = await withFactory(always(make));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatch(/^violation invalid-factory/);
    expect(findings[0]).toMatch(message);
  });

  it('refuses a factory that throws', async () => {
    const factory = { row: () => Promise.reject(new Error('no parent')) };
    expect(await withFactory(factory)).toEqual([
      'violation invalid-factory: the row factory failed: no parent',
    ]);
  });

  it('takes an error that is not the expected refusal for a finding', async () => {
    // The changed value is not allowed, so every UPDATE that reaches the own row fails.
    const factory = always(() => row({}, { column: 'code', value: null as never }));
    const findings = await withFactory(factory);
    expect(findings.length).toBeGreaterThan(0);
    for (const finding of findings) {
      expect(finding).toMatch(
        /^unexpected-error (own-row|foreign-update): .* 23502 null value in column "code"/,
      );
    }
  });

  it('does not take a broken executor for a result', async () => {
    const options = await copy.options(SAMPLE);
    const broken = { ...options, runWith: () => Promise.reject(new Error('connection lost')) };
    await expect(runPolicyBehaviour(broken)).rejects.toThrow('connection lost');
    const used = { ...options, runWith: transactions(await copy.connect('app_runtime')) };
    await expect(runPolicyBehaviour(used)).rejects.toThrow('did not give a new session');
  });
});

describe('the tenant root', () => {
  const TENANT = 'app.tenant';
  const run = async (change: Partial<RowFactory>) => {
    const factory = rowFactories.get(TENANT);
    if (!factory) throw new Error('no factory');
    const factories = new Map([...rowFactories, [TENANT, { ...factory, ...change }]]);
    const { findings } = await runPolicyBehaviour({ ...(await copy.options(TENANT)), factories });
    return [...new Set(findings.map(({ check }) => check))];
  };

  it('is tried by its own column, and must say which values are unique across tenants', async () => {
    expect(await run({})).toEqual([]);
    expect(await run({ acrossTenants: [] })).toEqual(['shared-key']);
    // Said of a column that is not.
    expect(await run({ acrossTenants: ['slug', 'name'] })).toEqual(['shared-key']);
    expect(await run({ denied: ['MOVE'] })).toEqual(['own-row']);
    // A row that cannot be moved for lack of the privilege is said to be so.
    expect(await run({ denied: ['DELETE'] })).toEqual(['tenant-move']);
  });

  it('has a factory that leaves out the column the suite sets', async () => {
    const row = () =>
      Promise.resolve({ values: { id: randomUUID() }, change: { column: 'name', value: 'x' } });
    expect(await run({ row })).toEqual(['invalid-factory']);
  });
});

describe('the suites of the shared tables', () => {
  const GLOBAL = 'app.app_user';
  const MEMBERS = 'app.membership';
  const shares = (visible: [string, string[]][], all: string[]): SharedRows => ({
    ...{ visible: new Map(visible), all },
  });
  const run = async (change: Partial<SharedOptions>) => {
    const options = { ...(await copy.shared()), ...change };
    const { findings } = await (change.globalFactories
      ? runGlobalBehaviour(options)
      : runPreLoginBehaviour(options));
    return findings.map(({ check, table, detail }) => `${check} ${table}: ${detail}`);
  };
  /** The same mistakes in either kind of factory. */
  const kinds = [
    {
      kind: 'global',
      table: GLOBAL,
      with: (factory?: GlobalFactory, name = GLOBAL) =>
        run({
          globalFactories: new Map([
            ...globalFactories,
            ...(factory ? [[name, factory] as const] : []),
          ]),
        }),
      without: () => run({ globalFactories: new Map() }),
    },
    {
      kind: 'pre-login',
      table: MEMBERS,
      with: (factory?: PreLoginFactory, name = MEMBERS) =>
        run({
          preLoginFactories: new Map([
            ...preLoginFactories,
            ...(factory ? [[name, factory] as const] : []),
          ]),
        }),
      without: () => run({ preLoginFactories: new Map() }),
    },
  ];

  it.each(kinds)('need a factory for every table, and none for another: $kind', async (one) => {
    expect(await one.with()).toEqual([]);
    expect((await one.without()).join()).toContain(`missing-factory ${one.table}`);
    const stale = await one.with(
      { key: 'id', rows: () => Promise.resolve(shares([], [])) },
      'app.gone',
    );
    expect(stale).toHaveLength(1);
    expect(stale[0]).toContain('stale-factory app.gone');
  });

  it.each(
    kinds.flatMap((one) => {
      const cases: [string, GlobalFactory['rows'], string][] = [
        ['throws', () => Promise.reject(new Error('no rows')), 'the factory failed: no rows'],
        [
          'gives a reader nothing',
          (_, [a]) => Promise.resolve(shares([[a, ['x']]], ['x', 'y'])),
          'without a row of its own',
        ],
        [
          'shows everyone everything',
          (_, [a, b]) =>
            Promise.resolve(
              shares(
                [
                  [a, ['x']],
                  [b, ['x']],
                ],
                ['x'],
              ),
            ),
          'every reader sees every row',
        ],
        [
          'names a row it did not make',
          (_, [a, b]) =>
            Promise.resolve(
              shares(
                [
                  [a, ['x']],
                  [b, ['z']],
                ],
                ['x', 'y'],
              ),
            ),
          'an unknown key',
        ],
      ];
      return cases.map(([title, rows, message]) => ({ ...one, title, rows, message }));
    }),
  )('refuse a $kind factory that $title', async ({ with: use, table, rows, message }) => {
    const findings = await use({ key: 'id', rows });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain(`invalid-factory ${table}`);
    expect(findings[0]).toContain(message);
  });

  it('need a factory for the table that is only added to, and none for another', async () => {
    const PLATFORM = 'app.platform_audit_event';
    const options = await copy.shared();
    const found = async (appendOnlyFactories: SharedOptions['appendOnlyFactories']) => {
      const { findings } = await runGlobalBehaviour({
        ...{ ...options, only: PLATFORM },
        ...(appendOnlyFactories && { appendOnlyFactories }),
      });
      return findings.map(({ check, table }) => `${check} ${table}`);
    };
    expect(await found(undefined)).toEqual([]);
    expect(await found(new Map())).toEqual([`missing-factory ${PLATFORM}`]);
    const factory = appendOnlyFactories.get(PLATFORM);
    if (!factory) throw new Error('no factory');
    const stale = new Map([...appendOnlyFactories, ['app.gone', factory]]);
    expect(await found(stale)).toEqual(['stale-factory app.gone']);
  });

  it('need a factory for the table of a person, and none for another', async () => {
    const ACTIVE = 'app.active_tenant';
    const options = { ...(await copy.shared()), only: ACTIVE };
    const found = async (factories: typeof personFactories) => {
      const change = { ...options, personFactories: factories };
      const { findings } = await runPreLoginBehaviour(change);
      return findings.map(({ check, table }) => `${check} ${table}`);
    };
    expect(await found(personFactories)).toEqual([]);
    expect(await found(new Map())).toEqual([`missing-factory ${ACTIVE}`]);
    const factory = personFactories.get(ACTIVE);
    if (!factory) throw new Error('no factory');
    expect(await found(new Map([...personFactories, ['app.gone', factory]]))).toEqual([
      'stale-factory app.gone',
    ]);
    expect(() => {
      registerPersonFactory(ACTIVE, factory);
    }).toThrow('Two factories for the table of a person');
  });

  it('refuse a second factory for a table', () => {
    const factory = { key: 'id', rows: () => Promise.reject(new Error()) };
    expect(() => {
      registerGlobalFactory(GLOBAL, factory);
    }).toThrow('Two factories for the global table');
    expect(() => {
      registerPreLoginFactory(MEMBERS, factory);
    }).toThrow('Two pre-login factories');
  });

  it('need to know what app_auth may change of a person', async () => {
    const factory = globalFactories.get(GLOBAL);
    if (!factory) throw new Error('no factory');
    const { change, ...silent } = factory;
    expect(change).toBeDefined();
    const findings = await run({ globalFactories: new Map([[GLOBAL, silent]]) });
    expect(findings.join()).toContain('the factory must say what');
  });

  it('refuse a table on which the allowlist lets a role do more than they try', async () => {
    const { globals, tables } = await copy.shared();
    const writable = globals.map((ref) => ({
      ...ref,
      privileges: { ...ref.privileges, app_runtime: ['SELECT', 'UPDATE'] },
    }));
    const global = await run({
      globals: writable.filter((ref) => ref.name === 'app_user'),
      globalFactories,
    });
    expect(global.join()).toContain(`invalid-factory ${GLOBAL}`);
    const auth = tables.map((ref) => ({ ...ref, auth: ref.auth.length > 0 ? ['UPDATE'] : [] }));
    expect((await run({ tables: auth })).join()).toContain(`invalid-factory ${MEMBERS}`);
  });
});

describe('an append-only table', () => {
  const denied: RowFactory = { ...always(row), denied: ['UPDATE', 'DELETE'] };

  it('is green when its factory says what is denied, and only then', async () => {
    const other = await openCopy(template);
    try {
      const options = await other.options(SAMPLE);
      const run = async (factory: RowFactory) => {
        const factories = new Map([...rowFactories, [SAMPLE, factory]]);
        const { findings } = await runPolicyBehaviour({ ...options, factories });
        return [...new Set(findings.map((finding) => finding.check))];
      };
      // Named as denied, but allowed.
      expect(await run(denied)).toContain('own-row');
      await other.owner.query(`REVOKE UPDATE, DELETE ON ${SAMPLE} FROM app_runtime`);
      expect(await run(denied)).toEqual([]);
      expect(await run(always(row))).toEqual(['own-row', 'tenant-move']);

      // The rest is still checked.
      await other.owner.query(`ALTER TABLE ${SAMPLE} DISABLE ROW LEVEL SECURITY`);
      expect(await run(denied)).toEqual(
        expect.arrayContaining(['foreign-select', 'foreign-insert', 'no-context-select']),
      );
    } finally {
      await other.dispose();
    }
  });
});

describe('a foreign key on a generated state', () => {
  const tenantTable = (name: string, columns: string) => `
    CREATE TABLE app.${name} (tenant_id uuid NOT NULL, id uuid NOT NULL, ${columns},
      PRIMARY KEY (tenant_id, id));
    ALTER TABLE app.${name} ENABLE ROW LEVEL SECURITY;
    ALTER TABLE app.${name} FORCE ROW LEVEL SECURITY;
    CREATE POLICY tenant_isolation ON app.${name} FOR ALL TO app_runtime
      USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
      WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid));
    GRANT SELECT, INSERT, UPDATE, DELETE ON app.${name} TO app_runtime`;

  /** An archived row under a parent of its own tenant: the state in which the state key is off. */
  const child: RowFactory = {
    row: async (tx, tenantId) => {
      const parent = randomUUID();
      await tx.query('INSERT INTO app.state_parent (tenant_id, id) VALUES ($1, $2)', [
        tenantId,
        parent,
      ]);
      return {
        values: { id: randomUUID(), parent_id: parent, status: 'archived', note: 'before' },
        change: { column: 'note', value: 'after' },
      };
    },
  };
  const parent = always(() => ({
    values: { id: randomUUID() },
    change: { column: 'status', value: 'archived' },
  }));

  it('is a finding where it is the only key, and green beside a plain one', async () => {
    const other = await openCopy(template);
    try {
      await other.owner.query(
        tenantTable(
          'state_parent',
          `status text NOT NULL DEFAULT 'active',
           is_active boolean GENERATED ALWAYS AS (status = 'active') STORED,
           UNIQUE (tenant_id, id, is_active)`,
        ),
      );
      await other.owner.query(
        tenantTable(
          'state_child',
          `parent_id uuid NOT NULL, status text NOT NULL DEFAULT 'active', note text,
           must_be_active boolean
             GENERATED ALWAYS AS (CASE WHEN status = 'active' THEN true END) STORED,
           CONSTRAINT state_key FOREIGN KEY (tenant_id, parent_id, must_be_active)
             REFERENCES app.state_parent (tenant_id, id, is_active)`,
        ),
      );
      const factories = new Map([
        ...rowFactories,
        ['app.state_parent', parent],
        ['app.state_child', child],
      ]);
      const run = async () => {
        const options = await other.options('app.state_child', factories);
        const { findings } = await runPolicyBehaviour(options);
        return findings.map((finding) => `${finding.check}: ${finding.detail}`);
      };

      // What the finding is about: an archived row of B that points at a row of A is stored.
      const [a, b] = other.tenants;
      const theirs = randomUUID();
      const { runAs } = await other.options();
      await runAs(a, (tx) =>
        tx.query('INSERT INTO app.state_parent (tenant_id, id) VALUES ($1, $2)', [a, theirs]),
      );
      const crossing = () =>
        runAs(b, (tx) =>
          tx.query(
            `INSERT INTO app.state_child (tenant_id, id, parent_id, status)
             VALUES ($1, $2, $3, 'archived')`,
            [b, randomUUID(), theirs],
          ),
        );
      await expect(crossing()).resolves.toBeDefined();
      // Found from each of the two tenants.
      expect([...new Set(await run())]).toEqual([
        expect.stringMatching(/^foreign-reference: state_key: /),
      ]);

      await other.owner.query('DELETE FROM app.state_child');
      await other.owner.query(
        `ALTER TABLE app.state_child ADD CONSTRAINT plain_key
           FOREIGN KEY (tenant_id, parent_id) REFERENCES app.state_parent (tenant_id, id)`,
      );
      await expect(crossing()).rejects.toMatchObject({ code: '23503' });
      expect(await run()).toEqual([]);
    } finally {
      await other.dispose();
    }
  });

  it('is not held by a plain key that a NULL beside the id switches off', async () => {
    const other = await openCopy(template);
    try {
      await other.owner.query(
        tenantTable(
          'kind_parent',
          `status text NOT NULL DEFAULT 'active', kind text NOT NULL DEFAULT 'a',
           is_active boolean GENERATED ALWAYS AS (status = 'active') STORED,
           UNIQUE (tenant_id, id, kind), UNIQUE (tenant_id, id, is_active)`,
        ),
      );
      await other.owner.query(
        tenantTable(
          'kind_child',
          `parent_id uuid, parent_kind text, note text,
           CONSTRAINT kind_key FOREIGN KEY (tenant_id, parent_id, parent_kind)
             REFERENCES app.kind_parent (tenant_id, id, kind)`,
        ),
      );
      const factories = new Map([
        ...rowFactories,
        [
          'app.kind_parent',
          // The gate takes the new values of the referred columns from here.
          always(() => ({
            values: { id: randomUUID(), kind: 'a' },
            change: { column: 'status', value: 'archived' },
          })),
        ],
        [
          'app.kind_child',
          {
            row: async (tx, tenantId) => {
              const id = randomUUID();
              await tx.query('INSERT INTO app.kind_parent (tenant_id, id) VALUES ($1, $2)', [
                tenantId,
                id,
              ]);
              return {
                values: { id: randomUUID(), parent_id: id, parent_kind: 'a', note: 'before' },
                change: { column: 'note', value: 'after' },
              };
            },
          } satisfies RowFactory,
        ],
      ]);
      const run = async () => {
        const options = await other.options('app.kind_child', factories);
        const { findings } = await runPolicyBehaviour(options);
        return [...new Set(findings.map((finding) => `${finding.check}: ${finding.detail}`))];
      };
      const loose = expect.stringMatching(
        /^foreign-reference: kind_key: a NULL in parent_kind switches the key off/,
      ) as string;

      // What the finding is about: a row of B that points at a row of A is stored.
      const [a, b] = other.tenants;
      const theirs = randomUUID();
      const { runAs } = await other.options();
      await runAs(a, (tx) =>
        tx.query('INSERT INTO app.kind_parent (tenant_id, id) VALUES ($1, $2)', [a, theirs]),
      );
      const crossing = () =>
        runAs(b, (tx) =>
          tx.query('INSERT INTO app.kind_child (tenant_id, id, parent_id) VALUES ($1, $2, $3)', [
            b,
            randomUUID(),
            theirs,
          ]),
        );
      await expect(crossing()).resolves.toBeDefined();
      expect(await run()).toEqual([loose]);
      await other.owner.query('DELETE FROM app.kind_child');

      // Beside a state key it is no plain key either.
      await other.owner.query(
        `ALTER TABLE app.kind_child ADD COLUMN status text NOT NULL DEFAULT 'active',
           ADD COLUMN must_be_active boolean
             GENERATED ALWAYS AS (CASE WHEN status = 'active' THEN true END) STORED,
           ADD CONSTRAINT state_key FOREIGN KEY (tenant_id, parent_id, must_be_active)
             REFERENCES app.kind_parent (tenant_id, id, is_active)`,
      );
      expect((await run()).sort()).toEqual([
        loose,
        expect.stringMatching(/^foreign-reference: state_key: a row in another state/),
      ]);
      await other.owner.query('ALTER TABLE app.kind_child DROP CONSTRAINT state_key');

      // A CHECK that does not tie the two, and one that does.
      await other.owner.query(
        `ALTER TABLE app.kind_child ADD CONSTRAINT some_check
           CHECK (parent_kind IS NULL OR parent_id IS NOT NULL)`,
      );
      expect(await run()).toEqual([loose]);
      await other.owner.query(
        `ALTER TABLE app.kind_child ADD CONSTRAINT pair_check
           CHECK ((parent_kind IS NULL) = (parent_id IS NULL))`,
      );
      await expect(crossing()).rejects.toMatchObject({ code: '23514' });
      expect(await run()).toEqual([]);

      // Beside a key on the id alone, the loose one is harmless.
      await other.owner.query(
        `ALTER TABLE app.kind_child DROP CONSTRAINT pair_check, DROP CONSTRAINT some_check,
           ADD CONSTRAINT id_key FOREIGN KEY (tenant_id, parent_id)
             REFERENCES app.kind_parent (tenant_id, id)`,
      );
      await expect(crossing()).rejects.toMatchObject({ code: '23503' });
      expect(await run()).toEqual([]);

      // NOT NULL holds it as well.
      await other.owner.query(
        `ALTER TABLE app.kind_child DROP CONSTRAINT id_key,
           ALTER COLUMN parent_kind SET NOT NULL`,
      );
      expect(await run()).toEqual([]);
    } finally {
      await other.dispose();
    }
  });

  it('lets a key without a target id be optional, alone or with its columns tied', async () => {
    const other = await openCopy(template);
    try {
      await other.owner.query(
        tenantTable(
          'code_parent',
          `code text NOT NULL DEFAULT gen_random_uuid()::text, kind text NOT NULL DEFAULT 'a',
           UNIQUE (tenant_id, code), UNIQUE (tenant_id, code, kind)`,
        ),
      );
      await other.owner.query(
        tenantTable(
          'code_child',
          `parent_code text, parent_kind text, note text,
           CONSTRAINT code_key FOREIGN KEY (tenant_id, parent_code)
             REFERENCES app.code_parent (tenant_id, code)`,
        ),
      );
      const factories = new Map([
        ...rowFactories,
        [
          'app.code_parent',
          always(() => ({
            values: { id: randomUUID(), code: randomUUID(), kind: 'a' },
            change: { column: 'kind', value: 'b' },
          })),
        ],
        [
          'app.code_child',
          {
            row: async (tx, tenantId) => {
              const code = randomUUID();
              await tx.query(
                'INSERT INTO app.code_parent (tenant_id, id, code) VALUES ($1, $2, $3)',
                [tenantId, randomUUID(), code],
              );
              return {
                values: {
                  id: randomUUID(),
                  parent_code: code,
                  parent_kind: 'a',
                  note: 'before',
                },
                change: { column: 'note', value: 'after' },
              };
            },
          } satisfies RowFactory,
        ],
      ]);
      const run = async () => {
        const options = await other.options('app.code_child', factories);
        const { findings } = await runPolicyBehaviour(options);
        return [...new Set(findings.map((finding) => finding.detail.split(':')[1]?.trim()))];
      };
      expect(await run()).toEqual([]);

      await other.owner.query(
        `ALTER TABLE app.code_child DROP CONSTRAINT code_key,
           ADD CONSTRAINT code_key FOREIGN KEY (tenant_id, parent_code, parent_kind)
             REFERENCES app.code_parent (tenant_id, code, kind)`,
      );
      expect(await run()).toEqual([
        expect.stringMatching(/^a NULL in (parent_code, parent_kind|parent_kind, parent_code) /),
      ]);
      await other.owner.query(
        `ALTER TABLE app.code_child ADD CONSTRAINT pair_check
           CHECK ((parent_code IS NULL) = (parent_kind IS NULL))`,
      );
      expect(await run()).toEqual([]);
    } finally {
      await other.dispose();
    }
  });

  it.each(['app.org_node', 'app.membership'])('is green on %s', async (table) => {
    const { findings } = await runPolicyBehaviour(await copy.options(table));
    expect(findings).toEqual([]);
  });
});

describe('a result that is the same for everyone', () => {
  it('is a finding until it is declared with a reason, and the declaration must match', async () => {
    const other = await openCopy(template);
    try {
      const run = async (globalResults?: { object: string; reason: string }[]) => {
        const { findings } = await other.indirect(SAMPLE, globalResults);
        return findings.map((finding) => finding.detail.replace(/^.*: /, ''));
      };
      const declared = { object: 'app.version', reason: 'the same for everyone' };
      await other.owner.query(`CREATE VIEW app.version WITH (security_invoker = true)
                                 AS SELECT 42 AS number`);
      expect([...new Set(await run())]).toEqual(['shows something to a tenant without rows']);
      expect(await run([declared])).toEqual([]);
      expect(await run([{ ...declared, reason: ' ' }])).toEqual([
        'declared global without a reason',
      ]);
      expect(await run([declared, { ...declared, object: 'app.gone' }])).toEqual([
        'declared, but not there',
      ]);

      // Declared or not, another tenant's rows are never global.
      await other.superuser.query(`CREATE VIEW app.all_rows AS SELECT * FROM ${SAMPLE};
                                   GRANT SELECT ON app.all_rows TO app_runtime`);
      const leaking = { object: 'app.all_rows', reason: 'wrong' };
      expect(await run([declared, leaking])).toContain('shows a row of another tenant');
    } finally {
      await other.dispose();
    }
  });

  it('is a finding when a view takes rows of no known table', async () => {
    const other = await openCopy(template);
    try {
      await other.owner.query(`CREATE VIEW app.renamed WITH (security_invoker = true)
                                 AS SELECT tenant_id AS owner, id FROM ${SAMPLE}`);
      expect((await other.indirect()).findings.map((f) => `${f.table}: ${f.detail}`)).toEqual([
        'app.renamed: takes rows of no known table: extend the suite to insert through it',
      ]);
    } finally {
      await other.dispose();
    }
  });
});

describe('state that a write to a later table leaves in a session', () => {
  it('is found: every path writes all tables before it judges the first', async () => {
    const planted = await createTemplate(extraRoots('leaking-session'));
    const other = await openCopy(planted);
    try {
      const catalogue = await other.audit();
      const names = catalogue.tenantTables.map((ref) => `${ref.schema}.${ref.name}`);
      // The order of the gate's tests: the table that opens comes before the one that is written.
      expect(names.indexOf('app.audit_event')).toBeGreaterThanOrEqual(0);
      expect(names.indexOf('app.audit_event')).toBeLessThan(names.indexOf('app.org_node'));
      // Without a pooler, whose reset between transactions would take the state away.
      const path = await openPath(other, 'through withTenantTx, without a pooler', catalogue);
      const { runtime } = await path.judge('app.audit_event', ['runtime']);
      expect(runtime.findings.map(({ check }) => check)).toContain('foreign-select');
      expect([...new Set(runtime.findings.map(({ table }) => table))]).toEqual(['app.audit_event']);
    } finally {
      await other.dispose();
      await planted.drop();
    }
  });
});

describe('LEAK_GATE_EXTRA_MIGRATIONS', () => {
  it('adds one directory of the fixtures', () => {
    expect(extraRoots(undefined)).toEqual([]);
    const [root = ''] = extraRoots('leaking-migrations');
    expect(statSync(root).isDirectory()).toBe(true);
  });

  it.each(['', '.', '..', 'missing', '/tmp', '../src', 'leaking-migrations/..'])(
    'refuses %j',
    (name) => {
      expect(() => extraRoots(name)).toThrow('must name a directory');
    },
  );
});
