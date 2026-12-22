/** The behaviour suite against wrong input: it must refuse whatever would prove nothing. */
import type { ScratchDb } from '@aibos/db/test-support';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runPolicyBehaviour } from '../../src/leak-gate/behaviour.ts';
import {
  registerRowFactory,
  rowFactories,
  type NewRow,
  type RowFactory,
} from '../../src/leak-gate/rows.ts';
import {
  createTemplate,
  extraRoots,
  openCopy,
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

  it('fails for a tenant table without a row factory, and checks the others', async () => {
    const options = await copy.options();
    const factories = new Map([...rowFactories].filter(([name]) => name !== SAMPLE));
    const { checked, findings } = await runPolicyBehaviour({ ...options, factories });
    expect(findings.map((f) => `${f.check} ${f.table}`)).toEqual([`missing-factory ${SAMPLE}`]);
    expect(checked).not.toContain(SAMPLE);
    expect(checked.length).toBe(options.tables.length - 1);
  });

  it('fails for a row factory of a table that does not exist', async () => {
    const options = await copy.options();
    const factories = new Map([...rowFactories, ['app.gone', always(row)]]);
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
      expect(await run(always(row))).toEqual(['own-row']);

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
