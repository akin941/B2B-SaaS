/**
 * Runs ESLint with the repository's configuration on a scratch copy: `console` is an error in the
 * server and the packages, except in the commands that print by design, each named.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lintFiles } from './lint-fixture.ts';

const scratch = mkdtempSync(join(tmpdir(), 'eslint-console-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const code = 'export const say = (value: string) => {\n  console.log(value);\n};\n';
const RED = [
  'apps/server/src/http/a.ts',
  'apps/server/src/b.ts',
  'packages/audit/src/c.ts',
  // Another file of a directory with an excepted one.
  'packages/db/src/migrate/d.ts',
  'packages/testing/src/e.ts',
];
const GREEN = [
  'apps/server/src/list-routes.ts',
  'packages/db/src/migrate/cli.ts',
  'packages/testing/src/seed-cli.ts',
  'packages/audit/test/f.ts',
  'packages/audit/src/g.test.ts',
];

let messages: Map<string, string[]>;
beforeAll(() => {
  messages = lintFiles(scratch, new Map([...RED, ...GREEN].map((file) => [file, code])));
}, 60_000);

describe('console', () => {
  it.each(RED)('is refused in %s', (file) => {
    expect(messages.get(file)).toContain('no-console');
  });

  it.each(GREEN)('is left in %s', (file) => {
    expect(messages.get(file)).toEqual([]);
  });
});
