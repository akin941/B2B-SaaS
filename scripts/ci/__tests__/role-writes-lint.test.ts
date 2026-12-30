/**
 * Runs ESLint with the repository's configuration on a scratch copy: writing `app.role`,
 * `app.role_grant` or `app.role_assignment` is an error outside packages/authz, the seed, the leak
 * gate and tests. The rule is the one of the organization tree (tree-writes-lint.test.ts).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lintFiles } from './lint-fixture.ts';

const scratch = mkdtempSync(join(tmpdir(), 'eslint-roles-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const of = (statement: string) =>
  'declare const db: Record<string, (table: string) => unknown>;\n' +
  'declare const sql: (text: TemplateStringsArray) => unknown;\n' +
  `export const run = () => ${statement};\n`;

const WRITES: Readonly<Record<string, string>> = {
  'insert role': "db.insertInto?.('app.role')",
  'update role as text': "sql`UPDATE app.role SET status = 'archived'`",
  'insert grant': "db.insertInto?.('app.role_grant')",
  'delete assignment': "db.deleteFrom?.(['role_assignment'] as const)",
  'delete assignment as text': "'DELETE FROM app.role_assignment'",
};
const READS: Readonly<Record<string, string>> = {
  select: "db.selectFrom?.('app.role_assignment')",
  'locking read': 'sql`SELECT scope FROM app.role_grant FOR SHARE`',
  'another table': "db.updateTable?.('app.role_history')",
  'a database role': "'ALTER ROLE app_runtime NOLOGIN'",
};
const REFUSING = [
  'modules/sample/src',
  'packages/identity/src',
  'packages/platform/src',
  'apps/server/src',
];
const WRITERS = [
  'packages/authz/src/a.ts',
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
const allowed = WRITERS.map((file): [string, string] => [file, of(WRITES['insert grant'] ?? '')]);

let messages: Map<string, string[]>;
beforeAll(() => {
  messages = lintFiles(scratch, new Map([...red, ...green, ...allowed]));
}, 120_000);

describe('a write of the roles, their grants or their assignments', () => {
  it.each(red.map(([file]) => file))('is refused in %s', (file) => {
    expect(messages.get(file)).toContain('roles/no-write');
  });

  it.each([...green, ...allowed].map(([file]) => file))('is not reported in %s', (file) => {
    expect(messages.get(file)).not.toContain('roles/no-write');
    expect(messages.get(file)).not.toContain('fatal');
  });
});
