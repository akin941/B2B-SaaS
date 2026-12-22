/**
 * Writes the CycloneDX SBOM with `pnpm sbom` and checks that it can be trusted: it parses, has
 * components, and holds every production dependency of the apps, also those reached through
 * workspace packages. Run at the repository root.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { type Lock, productionClosure } from './lockfile.ts';

const OUT = 'dist/sbom/ai-business-os.cdx.json';

/** Whether pnpm installs the package here; a build for another platform is not listed. */
function installable(key: string, lock: Lock): boolean {
  const { os, cpu, libc } = lock.packages?.[key] ?? {};
  const header = (process.report.getReport() as { header: { glibcVersionRuntime?: string } })
    .header;
  const fits = (list: string[] | undefined, value: string): boolean =>
    !list || list.includes(value) || list.every((e) => e.startsWith('!') && e !== `!${value}`);
  return (
    fits(os, process.platform) &&
    fits(cpu, process.arch) &&
    (process.platform !== 'linux' || fits(libc, header.glibcVersionRuntime ? 'glibc' : 'musl'))
  );
}

/** Every production dependency an app's manifest names, whatever the lockfile says. */
function declared(): { name: string; version: string }[] {
  return readdirSync('apps').flatMap((app) => {
    const manifest = JSON.parse(readFileSync(join('apps', app, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    return Object.entries({ ...manifest.dependencies, ...manifest.optionalDependencies })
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
  const apps = readdirSync('apps').map((app) => `apps/${app}`);
  const expected = productionClosure(apps, installable);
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
