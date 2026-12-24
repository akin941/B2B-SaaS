/** Runs ESLint with the repository's configuration on files in a scratch copy of the workspace. */
import { cpSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { root, run } from './helpers.ts';

/** The rule of every message, by file; `fatal` where a file could not be read at all. */
export function lintFiles(
  scratch: string,
  files: ReadonlyMap<string, string>,
  /** Milliseconds ESLint may take. */
  timeout?: number,
): Map<string, string[]> {
  for (const file of ['eslint.config.js', 'tsconfig.base.json', 'package.json']) {
    cpSync(join(root, file), join(scratch, file));
  }
  symlinkSync(join(root, 'node_modules'), join(scratch, 'node_modules'));
  for (const [file, content] of files) {
    mkdirSync(dirname(join(scratch, file)), { recursive: true });
    writeFileSync(join(scratch, file), content);
  }
  const packages = [...files.keys()].flatMap(
    (file) => /^(apps|packages|modules|poc)\/[^/]+/.exec(file)?.[0] ?? [],
  );
  for (const dir of new Set([...packages, '.'])) {
    const up = dir === '.' ? './' : '../../';
    writeFileSync(
      join(scratch, dir, 'tsconfig.json'),
      JSON.stringify({
        extends: `${up}tsconfig.base.json`,
        compilerOptions: { allowImportingTsExtensions: true },
        include:
          dir === '.'
            ? ['scripts/**/*.ts']
            : ['src/**/*.ts', 'src/**/*.cts', 'test/**/*.ts', 'e2e/**/*.ts'],
      }),
    );
  }
  const result = run(
    join(root, 'node_modules/.bin/eslint'),
    ['--format', 'json', ...files.keys()],
    { cwd: scratch, ...(timeout === undefined ? {} : { timeout }) },
  );
  if (result.status === null) {
    throw new Error(`ESLint did not finish within ${String(timeout)} ms`);
  }
  const report = JSON.parse(result.stdout) as {
    filePath: string;
    messages: { ruleId: string | null }[];
  }[];
  return new Map(
    report.map(({ filePath, messages }) => [
      [...files.keys()].find((name) => filePath.endsWith(`/${name}`)) ?? filePath,
      messages.map((message) => message.ruleId ?? 'fatal'),
    ]),
  );
}
