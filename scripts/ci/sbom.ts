/**
 * Writes the CycloneDX SBOM with `pnpm sbom`, marks what only poc/ needs as not shipped, and
 * checks that it can be trusted: it parses, has components, and holds every production dependency
 * of the apps, also those reached through workspace packages. Run at the repository root.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Lock, productionClosure, workspaceLock } from './lockfile.ts';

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

interface Component {
  group?: string;
  name: string;
  version: string;
  scope?: string;
}

const fullName = (c: Component): string => (c.group ? `${c.group}/${c.name}` : c.name);

/**
 * Nothing under poc/ ships, though `pnpm sbom` lists it like the rest. A component is marked when
 * it is a package of poc/, or when poc/ needs it and no other package of the workspace does.
 */
function markUnshipped(components: Component[]): void {
  const importers = Object.keys(workspaceLock().importers ?? {});
  const poc = importers.filter((dir) => dir.startsWith('poc/'));
  // Every platform's builds: what some installation of the product needs is not marked.
  const product = productionClosure(importers.filter((dir) => !poc.includes(dir)));
  const onlyPoc = new Set([...productionClosure(poc)].filter((key) => !product.has(key)));
  const own = new Set(
    poc.map(
      (dir) =>
        (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name: string }).name,
    ),
  );
  for (const component of components) {
    const name = fullName(component);
    if (own.has(name) || onlyPoc.has(`${name}@${component.version}`)) {
      component.scope = 'excluded';
    }
  }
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
    components?: Component[];
  };
  if (bom.bomFormat !== 'CycloneDX' || !bom.components?.length) {
    throw new Error(`${OUT} is not a CycloneDX file with components`);
  }
  markUnshipped(bom.components);
  writeFileSync(OUT, `${JSON.stringify(bom, null, 2)}\n`);
  // "excluded" is how pnpm marks what only development needs.
  const listed = new Set(
    bom.components.filter((c) => c.scope !== 'excluded').map((c) => `${fullName(c)}@${c.version}`),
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
