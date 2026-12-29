/** What the gates read from pnpm-lock.yaml besides the resolutions themselves. */
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { parseAllDocuments } from 'yaml';

interface Dependencies {
  dependencies?: Record<string, string | { version: string }>;
  optionalDependencies?: Record<string, string | { version: string }>;
}

export interface Lock {
  importers?: Record<string, Dependencies>;
  snapshots?: Record<string, Dependencies>;
  packages?: Record<string, { os?: string[]; cpu?: string[]; libc?: string[] }>;
}

/** The workspace is the last document; the one before it is pnpm itself. */
export function workspaceLock(): Lock {
  return (parseAllDocuments(readFileSync('pnpm-lock.yaml', 'utf8')).at(-1)?.toJS() ?? {}) as Lock;
}

/**
 * name@version of everything the given importers ship: dependencies and optionalDependencies,
 * through workspace links. `wanted` can leave out an optional package (another platform's build).
 */
export function productionClosure(
  importers: string[],
  wanted: (key: string, lock: Lock) => boolean = () => true,
): Set<string> {
  const lock = workspaceLock();
  const found = new Set<string>();
  const seen = new Set<string>();
  const follow = (entry: Dependencies, dir: string | undefined): void => {
    for (const optional of [false, true]) {
      const field = optional ? entry.optionalDependencies : entry.dependencies;
      for (const [name, value] of Object.entries(field ?? {})) {
        const version = typeof value === 'string' ? value : value.version;
        if (version.startsWith('link:')) {
          importer(posix.join(dir ?? '.', version.slice('link:'.length)));
          continue;
        }
        const plain = `${name}@${version.split('(')[0] ?? ''}`;
        if (optional && !wanted(plain, lock)) continue;
        const key = `${name}@${version}`;
        if (seen.has(key)) continue;
        seen.add(key);
        found.add(plain);
        const snapshot = lock.snapshots?.[key];
        if (!snapshot) throw new Error(`${key} is not in the lockfile`);
        follow(snapshot, undefined);
      }
    }
  };
  const importer = (dir: string): void => {
    if (seen.has(dir)) return;
    seen.add(dir);
    const entry = lock.importers?.[dir];
    if (!entry) throw new Error(`${dir} is not in the lockfile`);
    follow(entry, dir);
  };
  importers.forEach(importer);
  return found;
}
