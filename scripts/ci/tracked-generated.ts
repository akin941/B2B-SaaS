/**
 * The boundary check does not read the generated folders that .dependency-cruiser.cjs excludes, so
 * a tracked source file (or symlink) in one of them would be a bridge nobody checks.
 * Run at the repository root.
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { gitList } from './git-range.ts';

try {
  const config = createRequire(import.meta.url)(resolve('.dependency-cruiser.cjs')) as {
    options: { exclude: { path: string[] } };
  };
  // Also node_modules: it is read only when something imports it.
  const unscanned = [...config.options.exclude.path, '(^|/)node_modules/'].map(
    (p) => new RegExp(p),
  );
  const found = gitList(['ls-files', '-s', '-z']).flatMap((line) => {
    const [meta = '', path = ''] = line.split('\t');
    const link = meta.startsWith('120000');
    // A link named like an excluded folder stands for everything behind it.
    const target = link ? `${path}/` : path;
    const source = link || /\.[cm]?[jt]sx?$/i.test(path);
    return source && unscanned.some((pattern) => pattern.test(target)) ? [path] : [];
  });
  if (found.length > 0) {
    console.error(
      `tracked-generated: FAILED, the boundary check does not read these files:\n  ${found.map((f) => JSON.stringify(f)).join('\n  ')}`,
    );
    process.exitCode = 1;
  } else {
    console.log('tracked-generated: PASSED');
  }
} catch (error) {
  console.error(`tracked-generated: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
