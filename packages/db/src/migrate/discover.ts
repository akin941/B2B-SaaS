/** Finds the migration files: one SQL script per file, owned by the package that owns the table. */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { MigrationError } from './error.ts';

export interface MigrationFile {
  /** The file name, `<YYYYMMDDHHMMSS>_<snake_case_name>.sql`. Its order is the apply order. */
  name: string;
  path: string;
  sql: string;
  sha256: string;
}

const NAME = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/;

/** A timestamp that is no real moment (month 99) would sort after every later file. */
function isMigrationName(name: string): boolean {
  const match = NAME.exec(name);
  if (!match) return false;
  const [, year, month, day, hour, minute, second] = match;
  const written = `${String(year)}-${String(month)}-${String(day)}T${String(hour)}:${String(minute)}:${String(second)}`;
  const moment = new Date(`${written}Z`);
  return !Number.isNaN(moment.getTime()) && moment.toISOString().startsWith(written);
}

/** The `migrations` directory of every package and module that has one. */
export async function findMigrationRoots(repositoryRoot: string): Promise<string[]> {
  const roots: string[] = [];
  for (const top of ['packages', 'modules']) {
    if (!existsSync(join(repositoryRoot, top))) continue;
    for (const name of (await readdir(join(repositoryRoot, top))).sort()) {
      const root = join(repositoryRoot, top, name, 'migrations');
      if (existsSync(root)) roots.push(root);
    }
  }
  return roots;
}

export async function discoverMigrations(roots: string[]): Promise<MigrationFile[]> {
  const files: MigrationFile[] = [];
  const timestamps = new Map<string, string>();
  for (const root of roots) {
    if (!(await stat(root).catch(() => undefined))?.isDirectory()) {
      throw new MigrationError('invalid-file', `Migration root is not a directory: ${root}`);
    }
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (entry.name === '.gitkeep') continue;
      const path = join(root, entry.name);
      // Anything else here would be silently left out, so it is an error.
      if (!entry.isFile() || !isMigrationName(entry.name)) {
        throw new MigrationError(
          'invalid-file',
          `Not a migration file (<YYYYMMDDHHMMSS>_<snake_case_name>.sql): ${path}`,
        );
      }
      const timestamp = entry.name.slice(0, 14);
      const other = timestamps.get(timestamp);
      if (other !== undefined) {
        throw new MigrationError(
          'invalid-file',
          `Duplicate migration timestamp ${timestamp}: ${other} and ${path}`,
        );
      }
      timestamps.set(timestamp, path);
      const bytes = await readFile(path);
      const sql = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (sql.trim() === '') {
        throw new MigrationError('invalid-file', `Migration file is empty: ${path}`);
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      files.push({ name: entry.name, path, sql, sha256 });
    }
  }
  return files.sort((a, b) => (a.name < b.name ? -1 : 1));
}
