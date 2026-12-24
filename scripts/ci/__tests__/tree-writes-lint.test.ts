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
  'a comment of several lines with stars':
    'sql`UPDATE /**\n * all * of / them\n **/ app.org_node SET a = 1`',
  'a comment inside a comment': 'sql`UPDATE /* a /* b */ c */ app.org_node SET name = 1`',
  'comments inside comments between all words':
    'sql`DELETE /* /* */ */ FROM /* x /* y */ -- z\n */ app.org_node`',
  'a comment mark inside a line comment': 'sql`UPDATE -- /* \n app.org_node SET a = 1`',
  'an opening mark before the statement': "'/* a UPDATE app.org_node'",
  'a line comment as the only space, beside a nested one':
    'sql`UPDATE--\nONLY/*/**/*/app.org_node SET a = 1`',
  'spaces around the dot': 'sql`UPDATE app . org_node SET name = 1`',
  'a comment before the dot': 'sql`DELETE FROM app /* s */ .\n org_node`',
  'a leading space in the name': "db.updateTable?.(' app.org_node')",
  'a computed member in a template': "db[`updateTable`]?.('app.org_node')",
};
const READS: Readonly<Record<string, string>> = {
  select: "db.selectFrom?.('app.org_node')",
  join: "db.innerJoin?.('app.org_node as node')",
  'a locking read': 'sql`SELECT id FROM app.org_node FOR UPDATE`',
  'another table': "db.updateTable?.('app.org_node_note')",
  'another table as text': 'sql`UPDATE app.membership SET home_node_id = 1`',
  'a commented read': 'sql`SELECT 1 /* before an UPDATE */ FROM app.org_node`',
  'a computed read': "db['selectFrom']?.(['app.org_node'] as const)",
  'a computed read in a template': "db[`selectFrom`]?.('app.org_node')",
  'the table only inside a comment': 'sql`UPDATE /* app.org_node */ app.membership SET a = 1`',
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

/** A pattern that can split a row of comments in several ways takes twice as long per comment. */
describe('a long commented statement', () => {
  const comments = '/* c */ '.repeat(400);
  const lines = '-- c\n'.repeat(400);

  it('is judged in linear time', { timeout: 100_000 }, () => {
    const directory = mkdtempSync(join(tmpdir(), 'eslint-long-'));
    const file = 'modules/sample/src/long.ts';
    const source =
      of(`sql\`UPDATE ${comments}app.membership SET a = 1\``) +
      `export const other = 'DELETE ${comments}${comments}x';\n` +
      `export const third = \`INSERT ${lines}${comments}y\`;\n`;
    try {
      const found = lintFiles(directory, new Map([[file, source]]), 90_000);
      expect(found.get(file)).not.toContain('tree/no-write');
      expect(found.get(file)).not.toContain('fatal');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
