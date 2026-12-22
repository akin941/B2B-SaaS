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
  ['a dynamic column from outside', inTx('return tx.dynamic.ref(v);')],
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
  ['a sentence', "export const label = 'Set role for the session';\n"],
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
  const paths = cases(
    place,
    'driver',
    DRIVER.map(([, , code]) => code),
  );
  return DRIVER.map(([title, rule], i) => [title, place, rule, paths[i] ?? ''] as const);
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
  it.each(driver)('rejects the driver: %s in %s', (_, __, rule, file) => {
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

  it('applies to the tests of a module and to CommonJS', () => {
    expect(messages.get(inTest)).toContain(SYNTAX);
    expect(messages.get(commonJs)).toContain(SYNTAX);
  });

  it.each(ownFiles)('leaves %s alone', (file) => {
    const found = messages.get(file);
    expect(found).toBeDefined();
    expect(found?.filter((rule) => [IMPORTS, SYNTAX, 'fatal'].includes(rule))).toEqual([]);
  });
});
