/**
 * Runs ESLint with the repository's configuration on a scratch copy: a server that could listen
 * beside the guard is made in apps/server/src/http/server.ts and nowhere else.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lintFiles } from './lint-fixture.ts';

const scratch = mkdtempSync(join(tmpdir(), 'eslint-server-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const IMPORTS = 'no-restricted-imports';
const SYNTAX = 'no-restricted-syntax';

const imported = (module: string, what = 'createServer') =>
  `import { ${what} } from '${module}';\nexport const x = ${what};\n`;
const whole = (module: string) => `import * as m from '${module}';\nexport const x = m;\n`;

const RED: [title: string, rule: string, code: string][] = [
  ['fastify', IMPORTS, "import Fastify from 'fastify';\nexport const app = Fastify;\n"],
  ['a re-export of fastify', IMPORTS, "export { fastify } from 'fastify';\n"],
  ['node:http', IMPORTS, imported('node:http')],
  ['http', IMPORTS, whole('http')],
  ['node:https', IMPORTS, imported('node:https')],
  ['node:http2', IMPORTS, imported('node:http2', 'createSecureServer')],
  ['a server of node:net', IMPORTS, imported('node:net')],
  ['the Server of net', IMPORTS, imported('net', 'Server')],
  ['the whole of node:net', IMPORTS, whole('node:net')],
  ['import() of fastify', SYNTAX, "export const load = () => import('fastify');\n"],
  ['require of node:http', SYNTAX, "export const x: unknown = require('node:http');\n"],
  [
    'a file of fastify',
    IMPORTS,
    "import Fastify from 'fastify/fastify.js';\nexport const a = Fastify;\n",
  ],
  ['a re-export of a file of fastify', IMPORTS, "export * from 'fastify/fastify.js';\n"],
  [
    'import() of a file of fastify',
    SYNTAX,
    "export const load = () => import('fastify/fastify.js');\n",
  ],
  ['a server of node:tls', IMPORTS, imported('node:tls')],
  ['the whole of tls', IMPORTS, whole('tls')],
  ['require of node:tls', SYNTAX, "export const x: unknown = require('node:tls');\n"],
  // The loaders stay refused where this rule replaces the one that refuses them.
  ['node:vm, as before', IMPORTS, whole('node:vm')],
];

const path = (index: number) => `apps/server/src/red${String(index)}.ts`;
const GREEN: [file: string, code: string][] = [
  [
    'apps/server/src/http/server.ts',
    "import Fastify from 'fastify';\nexport const app = Fastify;\n",
  ],
  ['apps/server/src/green.ts', imported('node:net', 'isIP')],
  ['apps/server/src/http/green.test.ts', imported('node:net', 'connect')],
  ['apps/server/test/green.ts', imported('node:net')],
  ['packages/red/test/green.ts', imported('node:tls')],
  ['apps/server/src/client.ts', imported('node:tls', 'connect')],
  // The two fakes of the eval harness, by their full paths.
  ['packages/testing/src/eval/fake-model.ts', imported('node:http')],
  ['packages/testing/src/eval/fake-external-service.ts', imported('node:http')],
];

/** Beside the two fakes, and named like them: still refused. */
const NOT_A_FAKE = [
  'packages/testing/src/eval/third.ts',
  'packages/testing/src/eval/fake-model-2.ts',
  'packages/testing/src/eval/deeper/fake-model.ts',
  'packages/testing/src/fake-external-service.ts',
  'packages/red/src/eval/fake-model.ts',
];

const FAKES = [
  'packages/testing/src/eval/fake-model.ts',
  'packages/testing/src/eval/fake-external-service.ts',
];
/** The two files may import `node:http`, and nothing else that makes a server or loads code. */
const NOT_IN_A_FAKE: [title: string, code: string][] = [
  ['fastify', "import Fastify from 'fastify';\nexport const x = Fastify;\n"],
  ['a file of fastify', "export * from 'fastify/fastify.js';\n"],
  ['http by its bare name', imported('http')],
  ['node:https', imported('node:https')],
  ['node:http2', imported('node:http2', 'createSecureServer')],
  ['a server of node:net', imported('node:net')],
  ['a server of node:tls', imported('node:tls')],
  ['node:vm', whole('node:vm')],
];

describe('the imports of a server', () => {
  let found: Map<string, string[]>;
  beforeAll(() => {
    const files = new Map([
      ...RED.map(([, , code], index): [string, string] => [path(index), code]),
      ['apps/server/src/http/other.ts', imported('node:http')],
      ['packages/red/src/index.ts', imported('node:http')],
      ['modules/red/src/index.ts', "import Fastify from 'fastify';\nexport const a = Fastify;\n"],
      // A directory named test inside the sources is production code.
      ['apps/server/src/test/red.ts', imported('node:http')],
      ['packages/red/src/test/red.ts', imported('node:http')],
      ...NOT_A_FAKE.map((file): [string, string] => [file, imported('node:http')]),
      ...GREEN,
    ]);
    found = lintFiles(scratch, files);
  }, 120_000);

  it.each(RED.map(([title, rule], index) => [title, rule, path(index)]))(
    'refuses %s',
    (_, rule, file) => {
      expect(found.get(file)).toContain(rule);
    },
  );

  it.each([
    'apps/server/src/http/other.ts',
    'packages/red/src/index.ts',
    'modules/red/src/index.ts',
    'apps/server/src/test/red.ts',
    'packages/red/src/test/red.ts',
    ...NOT_A_FAKE,
  ])('refuses it in %s', (file) => {
    expect(found.get(file)).toContain(IMPORTS);
  });

  it.each(GREEN.map(([file]) => file))('lets %s be', (file) => {
    const rules = found.get(file) ?? [];
    expect(rules.filter((rule) => rule === IMPORTS || rule === SYNTAX)).toEqual([]);
  });
});

describe.each(NOT_IN_A_FAKE)('a fake that imports %s', (_title, code) => {
  const own = mkdtempSync(join(tmpdir(), 'eslint-fake-'));
  let found: Map<string, string[]>;
  beforeAll(() => {
    found = lintFiles(own, new Map(FAKES.map((file) => [file, code])));
  }, 120_000);
  afterAll(() => {
    rmSync(own, { recursive: true, force: true });
  });

  it.each(FAKES)('is refused: %s', (file) => {
    expect(found.get(file)).toContain(IMPORTS);
  });
});
