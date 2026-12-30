/**
 * Runs ESLint with the repository's configuration on a scratch copy: the web app reads nothing of
 * the build environment, which would be compiled into the bundle, and writes nothing to the console.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lintFiles } from './lint-fixture.ts';

const scratch = mkdtempSync(join(tmpdir(), 'eslint-web-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const ENV: Record<string, string> = {
  'apps/web/src/read.ts': 'export const url = import.meta.env.VITE_API;\n',
  'apps/web/src/computed.ts': "export const url = import.meta['env'];\n",
  'apps/web/src/destructured.ts': 'const { env } = import.meta;\nexport const e = env;\n',
  'apps/web/src/alias.ts': 'const meta = import.meta;\nexport const e = meta;\n',
  'packages/contracts/src/cast.ts':
    'export const e = (import.meta as unknown as { env: string }).env;\n',
  // Vite would load every file the pattern matches, of any kind and from anywhere.
  'apps/web/src/glob.ts': "export const m = import.meta.glob('./*.es');\n",
  'apps/web/src/glob-cast.ts': "export const m = (import.meta as any).glob('./*');\n",
  'apps/web/src/glob-name.ts': "export const m = import.meta['glob']('./*');\n",
  'apps/web/test/in-a-test.ts': 'export const url = import.meta.env.VITE_API;\n',
};
const PLACE = 'apps/web/src/place.ts';
const CONSOLE = 'apps/web/src/console.ts';
const PRINTS = 'apps/web/e2e/prints.ts';
const printing = 'export const say = (value: string) => {\n  console.log(value);\n};\n';

let messages: Map<string, string[]>;
beforeAll(() => {
  const files = new Map([
    ...Object.entries(ENV),
    [PLACE, "export const icon = new URL('./icon.svg', import.meta.url);\n"],
    [CONSOLE, printing],
    [PRINTS, printing],
  ]);
  messages = lintFiles(scratch, files);
}, 60_000);

describe('the web app', () => {
  it.each(Object.keys(ENV))('may not read the build environment: %s', (file) => {
    expect(messages.get(file)).toContain('web/no-build-env');
  });

  it('may ask where a file of its own is', () => {
    expect(messages.get(PLACE)).not.toContain('web/no-build-env');
  });

  it('writes nothing to the console, but for the browser suite', () => {
    expect(messages.get(CONSOLE)).toContain('no-console');
    expect(messages.get(PRINTS)).not.toContain('no-console');
    expect(messages.get(PRINTS)).not.toContain('fatal');
  });
});
