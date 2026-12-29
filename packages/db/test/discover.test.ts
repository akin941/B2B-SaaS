/** File discovery needs no database. */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { discoverMigrations, findMigrationRoots } from '../src/migrate/index.ts';

const scratch = mkdtempSync(join(tmpdir(), 'discover-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

let count = 0;
function root(files: Record<string, string>): string {
  const directory = join(scratch, String(count++));
  mkdirSync(directory);
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(directory, name), sql);
  return directory;
}

const FIRST = '20260101000000_first.sql';
const SECOND = '20260102000000_second_step.sql';

describe('discoverMigrations', () => {
  it('sorts by timestamp across roots and hashes the bytes', async () => {
    const later = root({ [SECOND]: 'SELECT 2;', '.gitkeep': '' });
    const earlier = root({ [FIRST]: 'SELECT 1;' });
    const files = await discoverMigrations([later, earlier]);
    expect(files.map((file) => file.name)).toEqual([FIRST, SECOND]);
    expect(files[0]).toEqual({
      name: FIRST,
      path: join(earlier, FIRST),
      sql: 'SELECT 1;',
      sha256: createHash('sha256').update('SELECT 1;').digest('hex'),
    });
  });

  it.each([
    'first.sql',
    '2026_first.sql',
    '20260101000000_First.sql',
    '20260101000000-first.sql',
    '20260101000000_first.SQL',
    '20261301000000_no_such_month.sql',
    '20260230000000_no_such_day.sql',
    '99999999999999_forever_last.sql',
    'notes.txt',
  ])('refuses the badly named file %s', async (name) => {
    await expect(discoverMigrations([root({ [name]: 'SELECT 1;' })])).rejects.toThrow(
      /Not a migration file/,
    );
  });

  it('refuses a subdirectory and a symbolic link', async () => {
    const nested = root({});
    mkdirSync(join(nested, 'more'));
    await expect(discoverMigrations([nested])).rejects.toThrow(/Not a migration file/);
    const linked = root({});
    symlinkSync(join(root({ [FIRST]: 'SELECT 1;' }), FIRST), join(linked, FIRST));
    await expect(discoverMigrations([linked])).rejects.toThrow(/Not a migration file/);
  });

  it('refuses a duplicate timestamp across roots', async () => {
    const roots = [
      root({ [FIRST]: 'SELECT 1;' }),
      root({ '20260101000000_other.sql': 'SELECT 2;' }),
    ];
    await expect(discoverMigrations(roots)).rejects.toThrow(/Duplicate migration timestamp/);
  });

  it.each(['', '  \n\t\n'])('refuses the empty file %j', async (sql) => {
    await expect(discoverMigrations([root({ [FIRST]: sql })])).rejects.toThrow(/is empty/);
  });

  it('refuses a root that does not exist', async () => {
    await expect(discoverMigrations([join(scratch, 'nowhere')])).rejects.toThrow(/not a directory/);
  });

  it('refuses a symlinked root, and a symlinked package that has migrations', async () => {
    const target = root({ [FIRST]: 'SELECT 1;' });
    const repository = root({});
    mkdirSync(join(repository, 'packages/a'), { recursive: true });
    symlinkSync(target, join(repository, 'packages/a/migrations'));
    await expect(discoverMigrations(await findMigrationRoots(repository))).rejects.toThrow(
      /not a directory/,
    );
    const linked = root({});
    mkdirSync(join(linked, 'packages'));
    symlinkSync(join(repository, 'packages/a'), join(linked, 'packages/a'));
    await expect(findMigrationRoots(linked)).rejects.toThrow(/Symbolic link/);
  });

  it('reads the supersedes marker of the first line', async () => {
    const marker = `-- supersedes: ${FIRST} -- merged late\nSELECT 2;`;
    const files = await discoverMigrations([root({ [FIRST]: 'SELECT 1;', [SECOND]: marker })]);
    expect(files.map((file) => file.supersedes)).toEqual([undefined, FIRST]);
  });

  it('reads the marker from any line of the header, not from below it', async () => {
    const marker = `-- supersedes: ${FIRST} -- merged late`;
    const header = `-- contract: ${FIRST} covers table app.a -- gone\n${marker}\nSELECT 2;`;
    const below = `SELECT 3;\n${marker}`;
    const files = await discoverMigrations([
      root({ [FIRST]: 'SELECT 1;', [SECOND]: header, '20260103000000_c.sql': below }),
    ]);
    expect(files.map((file) => file.supersedes)).toEqual([undefined, FIRST, undefined]);
  });

  it.each<[string, Record<string, string>]>([
    ['a missing file', { [SECOND]: `-- supersedes: ${FIRST} -- gone\nSELECT 1;` }],
    [
      'a later file',
      { [FIRST]: `-- supersedes: ${SECOND} -- no\nSELECT 1;`, [SECOND]: 'SELECT 1;' },
    ],
    ['no reason', { [FIRST]: 'SELECT 1;', [SECOND]: `-- supersedes: ${FIRST}\nSELECT 1;` }],
  ])('refuses a supersedes marker naming %s', async (_name, files) => {
    await expect(discoverMigrations([root(files)])).rejects.toThrow(/supersedes/);
  });

  it('finds the migrations directory of every package and module', async () => {
    const repository = root({});
    for (const dir of ['packages/a/migrations', 'packages/b', 'modules/c/migrations', 'apps/d']) {
      mkdirSync(join(repository, dir), { recursive: true });
    }
    expect(await findMigrationRoots(repository)).toEqual([
      join(repository, 'packages/a/migrations'),
      join(repository, 'modules/c/migrations'),
    ]);
  });
});
