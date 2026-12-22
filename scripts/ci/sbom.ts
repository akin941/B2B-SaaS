/**
 * Writes the CycloneDX SBOM with `pnpm sbom` and checks that it can be trusted: it parses, has
 * components, and holds every production dependency of the apps, also those reached through
 * workspace packages. Run at the repository root.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, posix } from 'node:path';
import { parseAllDocuments } from 'yaml';

const OUT = 'dist/sbom/ai-business-os.cdx.json';

interface Dependencies {
  dependencies?: Record<string, string | { version: string }>;
}

interface Lock {
  importers?: Record<string, Dependencies>;
  snapshots?: Record<string, Dependencies>;
}

/** name@version of every production dependency of apps/*, from the lockfile. */
function productionClosure(): Set<string> {
  // The workspace is the last document; the one before it is pnpm itself.
  const lock = parseAllDocuments(readFileSync('pnpm-lock.yaml', 'utf8')).at(-1)?.toJS() as
    Lock | undefined;
  const found = new Set<string>();
  const seen = new Set<string>();
  const importer = (dir: string): void => {
    if (seen.has(dir)) return;
    seen.add(dir);
    const entry = lock?.importers?.[dir];
    if (!entry) throw new Error(`${dir} is not in the lockfile`);
    for (const [name, value] of Object.entries(entry.dependencies ?? {})) {
      const version = typeof value === 'string' ? value : value.version;
      if (version.startsWith('link:')) importer(posix.join(dir, version.slice('link:'.length)));
      else snapshot(name, version);
    }
  };
  const snapshot = (name: string, version: string): void => {
    const key = `${name}@${version}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.add(`${name}@${version.split('(')[0] ?? ''}`);
    const entry = lock?.snapshots?.[key];
    if (!entry) throw new Error(`${key} is not in the lockfile`);
    // Optional dependencies are platform builds; only the installed one is listed.
    for (const [child, value] of Object.entries(entry.dependencies ?? {})) {
      snapshot(child, typeof value === 'string' ? value : value.version);
    }
  };
  for (const app of readdirSync('apps')) importer(`apps/${app}`);
  return found;
}

/** Every production dependency an app's manifest names, whatever the lockfile says. */
function declared(): { name: string; version: string }[] {
  return readdirSync('apps').flatMap((app) => {
    const manifest = JSON.parse(readFileSync(join('apps', app, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    return Object.entries(manifest.dependencies ?? {})
      .filter(([, version]) => !version.startsWith('workspace:'))
      .map(([name, version]) => ({ name, version }));
  });
}

try {
  // A file left by an earlier run must not stand in for this one.
  rmSync(OUT, { force: true });
  const run = spawnSync('pnpm', ['sbom', '--sbom-format', 'cyclonedx', '--out', OUT], {
    stdio: 'inherit',
  });
  if (run.status !== 0) throw new Error('pnpm sbom failed');
  const text = readFileSync(OUT, 'utf8');
  const bom = JSON.parse(text) as {
    bomFormat?: string;
    components?: { group?: string; name: string; version: string; scope?: string }[];
  };
  if (bom.bomFormat !== 'CycloneDX' || !bom.components?.length) {
    throw new Error(`${OUT} is not a CycloneDX file with components`);
  }
  // "excluded" is how pnpm marks what only development needs.
  const listed = new Set(
    bom.components
      .filter((c) => c.scope !== 'excluded')
      .map((c) => `${c.group ? `${c.group}/` : ''}${c.name}@${c.version}`),
  );
  const expected = productionClosure();
  for (const { name, version } of declared()) expected.add(`${name}@${version}`);
  const missing = [...expected].filter((key) => !listed.has(key));
  if (missing.length > 0) throw new Error(`production dependencies missing: ${missing.join(', ')}`);
  console.log(
    `sbom: PASSED, ${OUT}: ${String(bom.components.length)} components, ` +
      `${String(expected.size)} production dependencies of apps/* checked`,
  );
} catch (error) {
  console.error(`sbom: FAILED, ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
