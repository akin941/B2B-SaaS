/**
 * Runs ESLint with the repository's configuration on a scratch copy: writing `app.org_node` is an
 * error outside the organization package, the seed, the leak gate and tests. Reading is free.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lintFiles } from './lint-fixture.ts';

const scratch = mkdtempSync(join(tmpdir(), 'eslint-tree-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const of = (statement: string) =>
  'declare const db: Record<string, (table: string) => unknown>;\n' +
  'declare const sql: (text: TemplateStringsArray) => unknown;\n' +
  `export const run = () => ${statement};\n`;

const WRITES: Readonly<Record<string, string>> = {
  insert: "db.insertInto?.('app.org_node')",
  update: "db.updateTable?.('app.org_node as node')",
  delete: "db.deleteFrom?.('app.org_node')",
  merge: "db.mergeInto?.('app.org_node')",
  'without the schema': "db.updateTable?.('org_node')",
  'a template name': 'db.updateTable?.(`app.org_node`)',
  'insert as text': 'sql`INSERT INTO app.org_node (id) VALUES (1)`',
  'update as text': 'sql`update\n  app.org_node SET name = 1`',
  'delete as text': 'sql`DELETE FROM ONLY "app"."org_node"`',
  'text in a string': "'TRUNCATE TABLE app.org_node'",
  'a list': "db.deleteFrom?.(['app.org_node'])",
  'as const': "db.updateTable?.('app.org_node' as const)",
  satisfies: "db.insertInto?.('app.org_node' satisfies string)",
  'a list as const': "db.updateTable?.(['app.org_node as node'] as const)",
  'a computed member': "db['updateTable']?.('app.org_node')",
  'a block comment': 'sql`UPDATE /* all of them */ app.org_node SET name = 1`',
  'a line comment': 'sql`DELETE FROM -- every row\n app.org_node`',
  'comments between the words': 'sql`INSERT/**/INTO/* t */app.org_node (id) VALUES (1)`',
};
const READS: Readonly<Record<string, string>> = {
  select: "db.selectFrom?.('app.org_node')",
  join: "db.innerJoin?.('app.org_node as node')",
  'a locking read': 'sql`SELECT id FROM app.org_node FOR UPDATE`',
  'another table': "db.updateTable?.('app.org_node_note')",
  'another table as text': 'sql`UPDATE app.membership SET home_node_id = 1`',
  'a commented read': 'sql`SELECT 1 /* before an UPDATE */ FROM app.org_node`',
  'a computed read': "db['selectFrom']?.(['app.org_node'] as const)",
};

const REFUSING = [
  'modules/sample/src',
  'packages/identity/src',
  'apps/server/src',
  'packages/testing/src/fixture',
];
/** Where the same writes are allowed. */
const WRITERS = [
  'packages/organization/src/a.ts',
  'packages/testing/src/fixture/db-sink.ts',
  'packages/testing/src/leak-gate/b.ts',
  'packages/identity/test/c.ts',
  'modules/sample/src/d.test.ts',
];

const slug = (name: string) => name.replaceAll(' ', '-');
const red = Object.entries(WRITES).flatMap(([name, statement]) =>
  REFUSING.map((directory): [string, string] => [`${directory}/w-${slug(name)}.ts`, of(statement)]),
);
const green = Object.entries(READS).map(([name, statement]): [string, string] => [
  `modules/sample/src/r-${slug(name)}.ts`,
  of(statement),
]);
const allowed = WRITERS.map((file): [string, string] => [file, of(WRITES['insert'] ?? '')]);

let messages: Map<string, string[]>;
beforeAll(() => {
  messages = lintFiles(scratch, new Map([...red, ...green, ...allowed]));
}, 120_000);

describe('a write of app.org_node', () => {
  it.each(red.map(([file]) => file))('is refused in %s', (file) => {
    expect(messages.get(file)).toContain('tree/no-write');
  });

  it.each([...green, ...allowed].map(([file]) => file))('is not reported in %s', (file) => {
    expect(messages.get(file)).not.toContain('tree/no-write');
    expect(messages.get(file)).not.toContain('fatal');
  });
});
