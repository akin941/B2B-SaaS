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
  'packages/audit/test/f.ts',
  'packages/audit/src/g.test.ts',
];

const OTHER_WAYS: Record<string, string> = {
  'apps/server/src/alias.ts': 'export const c = console;\n',
  'apps/server/src/destructured.ts': 'const { log } = console;\nexport const say = log;\n',
  'apps/server/src/of-global.ts': 'export const say = globalThis.console.log;\n',
};
const WORKER = 'apps/server/src/worker.ts';

let messages: Map<string, string[]>;
beforeAll(() => {
  const files = [...RED, ...GREEN].map((file): [string, string] => [file, code]);
  const worker: [string, string] = [WORKER, "export const w = new Worker('x');\n"];
  messages = lintFiles(scratch, new Map([...files, ...Object.entries(OTHER_WAYS), worker]));
}, 60_000);

describe('console', () => {
  it.each(Object.keys(OTHER_WAYS))('is refused as %s', (file) => {
    expect(messages.get(file)).toContain('no-restricted-globals');
  });

  // The rule for the global replaces the one that refuses `Worker`: it must still be refused.
  it('leaves the refusal of Worker in force', () => {
    expect(messages.get(WORKER)).toContain('no-restricted-globals');
  });

  it.each(RED)('is refused in %s', (file) => {
    expect(messages.get(file)).toContain('no-console');
  });

  it.each(GREEN)('is left in %s', (file) => {
    expect(messages.get(file)).toEqual([]);
  });
});
