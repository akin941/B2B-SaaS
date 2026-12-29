/**
 * Runs ESLint with the repository's configuration on a scratch copy: outside packages/db no code
 * reaches the driver, sets a tenant or puts a value into SQL text.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lintFiles } from './lint-fixture.ts';

const scratch = mkdtempSync(join(tmpdir(), 'eslint-gate-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const IMPORTS = '@typescript-eslint/no-restricted-imports';
const SYNTAX = 'no-restricted-syntax';
const TX = "import { sql } from 'kysely';\nimport type { TenantTx } from '@aibos/db';\n";
const inTx = (body: string) =>
  `${TX}export const f = (tx: TenantTx, v: string) => {\n  ${body}\n};\n`;

const DRIVER: [title: string, rule: string, code: string][] = [
  ['pg', IMPORTS, "import pg from 'pg';\nexport const c = pg.Client;\n"],
  ['pg by name', IMPORTS, "import { Pool } from 'pg';\nexport const p = Pool;\n"],
  ['a re-export of pg', IMPORTS, "export { Client } from 'pg';\n"],
  ['pg-pool', IMPORTS, "import Pool from 'pg-pool';\nexport const p = Pool;\n"],
  ['a file of pg', IMPORTS, "import c from 'pg/lib/client.js';\nexport const d = c;\n"],
  ['import() of pg', SYNTAX, "export const load = () => import('pg');\n"],
  ['require of pg', SYNTAX, "export const c: unknown = require('pg');\n"],
  ['Kysely', IMPORTS, "import { Kysely } from 'kysely';\nexport const k = Kysely;\n"],
  [
    'PostgresDialect',
    IMPORTS,
    "import { PostgresDialect } from 'kysely';\nexport const d = PostgresDialect;\n",
  ],
  [
    'CompiledQuery',
    IMPORTS,
    "import { CompiledQuery } from 'kysely';\nexport const q = CompiledQuery.raw('x');\n",
  ],
  [
    'Kysely under another name',
    IMPORTS,
    "import { sql, Kysely as K } from 'kysely';\nexport const k = [sql, K];\n",
  ],
  ['the namespace of kysely', IMPORTS, "import * as k from 'kysely';\nexport const x = k;\n"],
  ['a re-export of everything', IMPORTS, "export * from 'kysely';\n"],
  ['import() of kysely', SYNTAX, "export const load = () => import('kysely');\n"],
];

const CONTEXT: [title: string, code: string][] = [
  ['set_config', inTx('return sql`SELECT set_config(${v}, ${v}, false)`.execute(tx);')],
  ['the tenant setting', "export const name = 'app.tenant_id';\n"],
  ['the user setting', "export const name = 'app.user_id';\n"],
  ['the tenant setting in a template', 'export const name = `current app.tenant_id`;\n'],
  ['SET LOCAL', inTx('return sql`SET LOCAL statement_timeout = 1`.execute(tx);')],
  ['SET LOCAL over two lines', "export const text = 'SET\\n  LOCAL x = 1';\n"],
  ['set local', "export const text = 'set local x = 1';\n"],
  ['SET ROLE', "export const text = 'SET ROLE app_owner';\n"],
  ['SET SESSION', "export const text = 'SET SESSION AUTHORIZATION x';\n"],
];

const SQL_TEXT: [title: string, code: string][] = [
  ['a template literal', inTx('return sql.raw(`SELECT * FROM app.t WHERE c = ${v}`).execute(tx);')],
  ['a concatenation', inTx("return sql.raw('SELECT * FROM app.t WHERE c = ' + v).execute(tx);")],
  ['a raw part of a statement', inTx('return sql`SELECT ${sql.raw(v)}`.execute(tx);')],
  ['sql.lit', inTx('return sql`SELECT ${sql.lit(v)}`.execute(tx);')],
  ['sql[…]', inTx("return sql['raw'](v).execute(tx);")],
  [
    'sql called as a function',
    inTx('return sql([v] as unknown as TemplateStringsArray).execute(tx);'),
  ],
  ['sql under another name', "import { sql as s } from 'kysely';\nexport const x = s;\n"],
  ['sql in a variable', inTx('const s = sql;\n  return s.raw(v).execute(tx);')],
  ['raw taken out of sql', inTx('const { raw } = sql;\n  return raw(v).execute(tx);')],
  [
    'a query written by hand',
    inTx('return tx.executeQuery({ sql: `SELECT ${v}`, parameters: [] } as never);'),
  ],
  ['the executor', inTx('return tx.getExecutor();')],
  ['a table name from outside', inTx('return sql`SELECT * FROM ${sql.table(v)}`.execute(tx);')],
  [
    'a table name in a template literal',
    inTx('return sql`SELECT * FROM ${sql.table(`app.${v}`)}`.execute(tx);'),
  ],
  ['a column name from outside', inTx('return sql`SELECT ${sql.ref(v)}`.execute(tx);')],
  ['an identifier from outside', inTx("return sql`SELECT ${sql.id('t', v)}`.execute(tx);")],
  [
    'a function name from outside',
    `${TX}import type { ExpressionBuilder } from 'kysely';
export const f = (tx: TenantTx, eb: ExpressionBuilder<object, never>, name: string, arg: string) =>
  tx.selectNoFrom(eb.fn<string>(name, [eb.val(arg)]).as('x')).execute();\n`,
  ],
  ['a function name of tx.fn', inTx('return tx.fn(v, []);')],
  ["a function name of tx['fn']", inTx("return tx['fn'](v, []);")],
  ['a function name in a template literal', inTx('return tx.fn(`app.${v}`, []);')],
  ['an aggregate from outside', inTx('return tx.fn.agg(v, []);')],
  ['fn under another name', inTx('const g = tx.fn;\n  return g(v, []);')],
  ['fn assigned to another name', inTx('let g;\n  g = tx.fn;\n  return g(v, []);')],
  ['fn taken out under another name', inTx('const { fn: g } = tx;\n  return g(v, []);')],
  [
    'fn as a parameter',
    `${TX}export const f = (tx: TenantTx, v: string) =>
  tx.selectNoFrom(({ fn }) => fn<string>(v, []).as('x')).execute();\n`,
  ],
  [
    'fn as a parameter under another name',
    `${TX}export const f = (tx: TenantTx, v: string) =>
  tx.selectNoFrom(({ fn: g }) => g<string>(v, []).as('x')).execute();\n`,
  ],
  ["an aggregate of fn['agg']", inTx("return tx.fn['agg'](v, []);")],
  ['a function name of fn taken out', inTx('const { fn } = tx;\n  return fn(v, []);')],
  ['an aggregate of fn taken out', inTx('const { fn } = tx;\n  return fn.agg(v, []);')],
  ['a dynamic column from outside', inTx('return tx.dynamic.ref(v);')],
];

/** With `import { createDb, issueTenantContext }`, which the package itself may use. */
const USES = "import { createDb, issueTenantContext } from '@aibos/db/bootstrap';\n";
const PASSED_ON: [title: string, code: string][] = [
  ['export … from', "export { createDb } from '@aibos/db/bootstrap';\n"],
  ['export … from under another name', "export { createDb as c } from '@aibos/db/bootstrap';\n"],
  ['a type from it', "export type { DbConfig } from '@aibos/db/bootstrap';\n"],
  ['export *', "export * from '@aibos/db/bootstrap';\n"],
  ['export * as', "export * as b from '@aibos/db/bootstrap';\n"],
  ['import, then export', `${USES}export { createDb, issueTenantContext };\n`],
  ['a default export', `${USES}export default createDb;\n`],
  ['a wrapper object', `${USES}export const tools = { issueTenantContext };\n`],
  ['a wrapper object by key', `${USES}export const tools = { make: createDb };\n`],
  ['a wrapper class', `${USES}export class Tools {\n  make = createDb;\n}\n`],
  ['another variable', `${USES}const make = createDb;\nexport { make };\n`],
  ['an argument', `${USES}export const f = (g: (x: unknown) => void) => {\n  g(createDb);\n};\n`],
  [
    'another name on import',
    "import { createDb as c } from '@aibos/db/bootstrap';\nexport const make = c;\n",
  ],
  [
    'the pre-login database under another name',
    "import { createAuthDb as c } from '@aibos/db/bootstrap';\nexport const make = c;\n",
  ],
  [
    'the pre-login database exported',
    "import { createAuthDb } from '@aibos/db/bootstrap';\nexport { createAuthDb };\n",
  ],
  [
    'the database of the job queue exported',
    "import { createQueueDatabase } from '@aibos/db/bootstrap';\nexport { createQueueDatabase };\n",
  ],
  ['the namespace', "import * as b from '@aibos/db/bootstrap';\nexport const x = b;\n"],
  ['import()', "export const load = () => import('@aibos/db/bootstrap');\n"],
];

const GREEN: [title: string, code: string][] = [
  ['types of pg', "import type { ClientConfig } from 'pg';\nexport type C = ClientConfig;\n"],
  [
    'types of kysely, beside sql',
    "import { sql, type Kysely } from 'kysely';\nexport const s = sql`true`;\nexport type K = Kysely<object>;\n",
  ],
  [
    'the JSON helpers',
    "import { jsonArrayFrom } from 'kysely/helpers/postgres';\nexport const j = jsonArrayFrom;\n",
  ],
  ['the job library', "import { PgBoss } from 'pg-boss';\nexport const b = PgBoss;\n"],
  ['a value as a parameter', inTx('return sql`SELECT * FROM app.t WHERE c = ${v}`.execute(tx);')],
  [
    'a name from a constant map',
    `const COLUMNS = { name: 't.name' } as const;\n${inTx(
      'return sql`SELECT ${sql.ref(COLUMNS[v as keyof typeof COLUMNS])}`.execute(tx);',
    )}`,
  ],
  ['a written name', inTx("return sql`SELECT * FROM ${sql.table('app.t')}`.execute(tx);")],
  ['a written function name', inTx("return tx.fn('lower', [sql`${v}`]);")],
  [
    'a function name from a constant map',
    `const FUNCTIONS = { low: 'lower' } as const;\n${inTx(
      'return tx.fn(FUNCTIONS[v as keyof typeof FUNCTIONS], [sql`${v}`]);',
    )}`,
  ],
  [
    'a callback named fn',
    'export const apply = (fn: (x: number) => number, x: number) => fn(x);\n',
  ],
  [
    'a function named fn',
    'const fn = (n: number): number => n + 1;\nexport const twice = (n: number) => fn(fn(n));\n',
  ],
  [
    'a function named fn that calls itself',
    'export function run(fn: (tx: object) => void, tx: object) {\n  fn(tx);\n}\n',
  ],
  ['a mock', "import { vi } from 'vitest';\nexport const m = vi.fn(() => 1);\n"],
  [
    'names that end like set_config',
    inTx('return sql`SELECT offset_config FROM "app"."asset_config"`.execute(tx);'),
  ],
  [
    'opening a database and issuing a context',
    `${USES}import type { DbConfig, TenantContextInput } from '@aibos/db/bootstrap';
export const f = async (config: DbConfig, input: TenantContextInput) =>
  issueTenantContext(await createDb(config), input);\n`,
  ],
  ['a sentence', "export const label = 'Set role for the session';\n"],
];

/** What works before a tenant is chosen; only identity and the server do. */
const PRE_LOGIN: [title: string, code: string][] = [
  [
    'opening it',
    `import { createAuthDb, type DbConfig } from '@aibos/db/bootstrap';
export const f = async (config: DbConfig) => (await createAuthDb(config)).close();\n`,
  ],
  ...['AuthDb', 'AuthTx'].map((name): [string, string] => [
    `the type ${name}`,
    `import type { ${name} } from '@aibos/db/bootstrap';\nexport type T = ${name}[];\n`,
  ]),
];

const files = new Map<string, string>();
const add = (file: string, content: string): string => {
  files.set(file, content);
  return file;
};
const cases = (place: string, kind: string, codes: readonly string[]) =>
  codes.map((code, i) => add(`${place}/${kind}-${String(i)}.ts`, code));

const USERS = ['apps/server/src', 'modules/crm/src', 'packages/identity/src'];
const everywhere = [...USERS, 'packages/testing/src'];
const driver = everywhere.flatMap((place) => {
  const all = [
    ...DRIVER,
    ...PASSED_ON.map(([title, code]) => [`bootstrap by ${title}`, SYNTAX, code] as const),
  ];
  const paths = cases(
    place,
    'driver',
    all.map(([, , code]) => code),
  );
  return all.map(([title, rule], i) => [title, place, rule, paths[i] ?? ''] as const);
});
const gate = USERS.flatMap((place) => {
  const all = [...CONTEXT, ...SQL_TEXT];
  const paths = cases(
    place,
    'gate',
    all.map(([, code]) => code),
  );
  return all.map(([title], i) => [title, place, paths[i] ?? ''] as const);
});
const green = USERS.flatMap((place) => {
  const paths = cases(
    place,
    'green',
    GREEN.map(([, code]) => code),
  );
  return GREEN.map(([title], i) => [title, place, paths[i] ?? ''] as const);
});
const preLogin = [
  ...[
    'packages/platform/src',
    'packages/events/src',
    'modules/crm/src',
    'packages/organization/src',
  ].map((place) => [place, false] as const),
  ...['packages/identity/src', 'apps/server/src', 'packages/testing/src'].map(
    (place) => [place, true] as const,
  ),
].flatMap(([place, allowed]) => {
  const paths = cases(
    place,
    'pre-login',
    PRE_LOGIN.map(([, code]) => code),
  );
  return PRE_LOGIN.map(([title], i) => ({ title, place, allowed, file: paths[i] ?? '' }));
});
preLogin.push({
  title: 'opening it',
  place: 'a test file',
  allowed: true,
  file: add('packages/platform/src/open.db.test.ts', PRE_LOGIN[0]?.[1] ?? ''),
});
/** The pool of the job library: the server opens it, and tests do. */
const OPENS_QUEUE = `import { createQueueDatabase, type QueueDatabaseConfig } from '@aibos/db/bootstrap';
export const f = async (config: QueueDatabaseConfig) => (await createQueueDatabase(config)).close();\n`;
const TAKES_QUEUE = `import type { QueueDatabase } from '@aibos/db/bootstrap';
export type T = QueueDatabase[];\n`;
const queue = [
  ...(
    [
      ['packages/events/src', false],
      ['packages/identity/src', false],
      ['packages/platform/src', false],
      ['modules/crm/src', false],
      ['apps/server/src', true],
      ['packages/events/test/support', true],
    ] as const
  ).map(([place, allowed]) => ({ place, allowed, file: add(`${place}/queue.ts`, OPENS_QUEUE) })),
  {
    place: 'packages/events/src, its type alone',
    allowed: true,
    file: add('packages/events/src/queue-type.ts', TAKES_QUEUE),
  },
  {
    place: 'a test file',
    allowed: true,
    file: add('packages/events/src/queue.db.test.ts', OPENS_QUEUE),
  },
];
// Its helpers may open the queue, and nothing else that the others may not.
const preLoginInEvents = add('packages/events/test/support/pre.ts', PRE_LOGIN[0]?.[1] ?? '');
const CASE = "export const f = (s: string) => s.toLocaleLowerCase('en');\n";
const localeCase = [
  add('packages/identity/src/case.ts', CASE),
  add('packages/identity/src/upper.ts', CASE.replace('Lower', 'Upper')),
  add(
    'packages/identity/src/taken.ts',
    "const { toLocaleLowerCase: f } = 'x';\nexport const g = f;\n",
  ),
];
const plainCase = add(
  'packages/identity/src/plain.ts',
  CASE.replace("toLocaleLowerCase('en')", 'toLowerCase()'),
);
const testedSetting = add('packages/platform/src/setting.test.ts', CONTEXT[0]?.[1] ?? '');
const ownFiles = [
  add('packages/db/src/own.ts', DRIVER.map(([, , code]) => code)[0] ?? ''),
  add('packages/db/src/setting.ts', CONTEXT[0]?.[1] ?? ''),
  add('packages/testing/test/setting.ts', CONTEXT[0]?.[1] ?? ''),
];
const inTest = add('modules/crm/src/some.test.ts', CONTEXT[0]?.[1] ?? '');
const commonJs = add('packages/identity/src/driver.cts', "const c = require('pg');\nexport = c;\n");

let messages: Map<string, string[]>;

beforeAll(() => {
  messages = lintFiles(scratch, files);
}, 120_000);

describe('the tenant gate', () => {
  it.each(driver)('rejects the driver, or passing it on: %s in %s', (_, __, rule, file) => {
    expect(messages.get(file)).toContain(rule);
  });

  it.each(gate)('rejects %s in %s', (_, __, file) => {
    expect(messages.get(file)).toContain(SYNTAX);
  });

  it.each(green)('accepts %s in %s', (_, __, file) => {
    const found = messages.get(file);
    expect(found).toBeDefined();
    expect(found?.filter((rule) => [IMPORTS, SYNTAX, 'fatal'].includes(rule))).toEqual([]);
  });

  it.each(preLogin)(
    'keeps the pre-login role to those that need it: $title in $place, allowed: $allowed',
    ({ allowed, file }) => {
      const found = messages.get(file);
      expect(found).toBeDefined();
      expect(found).not.toContain('fatal');
      expect(found?.includes(SYNTAX)).toBe(!allowed);
    },
  );

  it.each(queue)('keeps the job queue to who composes it: $place, allowed: $allowed', (item) => {
    const found = messages.get(item.file);
    expect(found).toBeDefined();
    expect(found).not.toContain('fatal');
    expect(found?.includes(SYNTAX)).toBe(!item.allowed);
  });

  it('keeps the pre-login role from the test helpers of the queue', () => {
    expect(messages.get(preLoginInEvents)).toContain(SYNTAX);
  });

  // On a Turkish system it would make another address of the same letters.
  it.each(localeCase)('rejects a change of case that follows the locale: %s', (file) => {
    expect(messages.get(file)).toContain('no-restricted-properties');
    expect(messages.get(plainCase)).not.toContain('no-restricted-properties');
  });

  it('applies to the tests of a module and to CommonJS', () => {
    expect(messages.get(testedSetting)).toContain(SYNTAX);
    expect(messages.get(inTest)).toContain(SYNTAX);
    expect(messages.get(commonJs)).toContain(SYNTAX);
  });

  it.each(ownFiles)('leaves %s alone', (file) => {
    const found = messages.get(file);
    expect(found).toBeDefined();
    expect(found?.filter((rule) => [IMPORTS, SYNTAX, 'fatal'].includes(rule))).toEqual([]);
  });
});
