/**
 * Runs ESLint with the repository's configuration on a scratch copy: writing `app.entitlement` or
 * `app.module_state` is an error outside the platform package, the seed, the leak gate and tests.
 * The rule is the one of the organization tree (tree-writes-lint.test.ts) for other tables.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lintFiles } from './lint-fixture.ts';

const scratch = mkdtempSync(join(tmpdir(), 'eslint-licence-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const of = (statement: string) =>
  'declare const db: Record<string, (table: string) => unknown>;\n' +
  'declare const sql: (text: TemplateStringsArray) => unknown;\n' +
  `export const run = () => ${statement};\n`;

const WRITES: Readonly<Record<string, string>> = {
  'insert entitlement': "db.insertInto?.('app.entitlement')",
  'update entitlement as text': 'sql`UPDATE app.entitlement SET valid_to = now()`',
  'delete state': "db.deleteFrom?.(['module_state'] as const)",
  'update state': "db.updateTable?.('app.module_state as s')",
  'truncate state as text': "'TRUNCATE app.module_state'",
};
const READS: Readonly<Record<string, string>> = {
  select: "db.selectFrom?.('app.entitlement')",
  'locking read': 'sql`SELECT state FROM app.module_state FOR UPDATE`',
  'the list of modules': "db.insertInto?.('app.module')",
  'another table': "db.updateTable?.('app.module_state_history')",
};
const REFUSING = [
  'modules/sample/src',
  'packages/organization/src',
  'packages/authz/src',
  'apps/server/src',
];
const WRITERS = [
  'packages/platform/src/a.ts',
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
const allowed = WRITERS.map((file): [string, string] => [
  file,
  of(WRITES['insert entitlement'] ?? ''),
]);

let messages: Map<string, string[]>;
beforeAll(() => {
  messages = lintFiles(scratch, new Map([...red, ...green, ...allowed]));
}, 120_000);

describe('a write of app.entitlement or app.module_state', () => {
  it.each(red.map(([file]) => file))('is refused in %s', (file) => {
    expect(messages.get(file)).toContain('licence/no-write');
  });

  it.each([...green, ...allowed].map(([file]) => file))('is not reported in %s', (file) => {
    expect(messages.get(file)).not.toContain('licence/no-write');
    expect(messages.get(file)).not.toContain('fatal');
  });
});
