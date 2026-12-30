/**
 * The `set-entitlement` mode on a database that the migrations made. What the write itself does is
 * packages/platform's (modules.db.test.ts); the process of its own is server-modes.db.test.ts.
 */
import { newId } from '@aibos/contracts';
import { findMigrationRoots } from '@aibos/db/migrate';
import {
  createScratchDatabase,
  localConnection,
  repositoryRoot,
  type ScratchDb,
} from '@aibos/db/test-support';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setEntitlementMode, UsageError } from '../src/set-entitlement.ts';

let scratch: ScratchDb;
let superuser: Awaited<ReturnType<ScratchDb['connect']>>;

beforeAll(async () => {
  scratch = await createScratchDatabase({
    migrationRoots: await findMigrationRoots(repositoryRoot),
  });
  superuser = await scratch.connect('superuser');
  await superuser.query(
    `INSERT INTO app.module (key, kind) VALUES ('sample', 'optional'), ('audit', 'core')`,
  );
});

afterAll(async () => {
  await superuser.end();
  await scratch.drop();
});

let tenantId: string;
beforeEach(async () => {
  tenantId = newId();
  await superuser.query(
    `INSERT INTO app.tenant (id, slug, name, locale, base_currency)
     VALUES ($1::uuid, $1::text, 'T', 'en', 'EUR')`,
    [tenantId],
  );
});

/** The mode with these arguments; the lines it said. */
async function run(args: readonly string[], lines: string[] = []): Promise<string[]> {
  const target = { role: 'app_owner', database: scratch.name, via: 'direct' } as const;
  const { host = '', port = 0 } = localConnection(target);
  const env = {
    ...{ DB_HOST: host, DB_PORT: String(port), DB_NAME: scratch.name },
    DB_OWNER_PASSWORD_FILE: resolve(repositoryRoot, 'infra/compose/.secrets/app_owner_password'),
  };
  await setEntitlementMode(env, args, (line) => lines.push(line));
  return lines;
}

const grant = (
  change: Readonly<Record<string, string>> = {},
  apply = true,
  said: string[] = [],
) => {
  const options = {
    ...{ tenant: tenantId, module: 'sample', 'valid-from': '2026-01-01T00:00:00Z' },
    ...{ 'valid-to': 'none', limits: '{"seats":3}', 'expected-version': 'none' },
    ...change,
  };
  const args = Object.entries(options).map(([name, value]) => `--${name}=${value}`);
  return run(apply ? [...args, '--apply'] : args, said);
};

const stored = async () =>
  (
    await superuser.query<{ version: number; limits: object }>(
      'SELECT version, limits FROM app.entitlement WHERE tenant_id = $1',
      [tenantId],
    )
  ).rows;
const events = async () =>
  (
    await superuser.query<{ actor_id: string }>(
      'SELECT actor_id FROM app.audit_event WHERE tenant_id = $1',
      [tenantId],
    )
  ).rows;

const AFTER = 'from 2026-01-01T00:00:00.000Z to no end, limits {"seats":3}, version 1';

const VERSION_CONFLICT = { code: 'VERSION_CONFLICT' };

describe('set-entitlement', () => {
  it('shows before and after and writes nothing without --apply', async () => {
    expect(await grant({}, false)).toEqual([
      `tenant ${tenantId}, module sample`,
      'before: none',
      `after: ${AFTER}`,
      'dry run: nothing was written; add --apply to write it',
    ]);
    expect(await stored()).toEqual([]);
    expect(await events()).toEqual([]);
  });

  it('writes the grant and its event with --apply, and changes it by version', async () => {
    expect(await grant()).toContain('written');
    expect(await stored()).toEqual([{ version: 1, limits: { seats: 3 } }]);
    expect(await events()).toEqual([{ actor_id: 'system:operator' }]);

    expect(await grant({ limits: '{}', 'expected-version': '1' })).toContain(`before: ${AFTER}`);
    expect(await stored()).toEqual([{ version: 2, limits: {} }]);
  });

  it.each([true, false])('refuses a version that has passed (--apply: %s)', async (apply) => {
    await grant();
    const said: string[] = [];
    await expect(grant({ limits: '{}' }, apply, said)).rejects.toMatchObject(VERSION_CONFLICT);
    expect(said).toEqual([`tenant ${tenantId}, module sample`, `current: ${AFTER}`]);
    expect(await stored()).toEqual([{ version: 1, limits: { seats: 3 } }]);
    expect(await events()).toHaveLength(1);
  });

  it('says that there is no grant where a version names one', async () => {
    const said: string[] = [];
    const failed = grant({ 'expected-version': '1' }, false, said);
    await expect(failed).rejects.toMatchObject(VERSION_CONFLICT);
    expect(said).toEqual([`tenant ${tenantId}, module sample`, 'current: none']);
  });

  it('writes once where two run at the same moment', async () => {
    const results = await Promise.allSettled([grant(), grant()]);
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((one) => one.status === 'rejected')).toMatchObject({
      reason: VERSION_CONFLICT,
    });
    expect(await stored()).toHaveLength(1);
    expect(await events()).toHaveLength(1);
  });

  it.each<[string, Record<string, string>, object]>([
    ['an unknown tenant', { tenant: newId() }, { code: 'NOT_FOUND', params: { field: 'tenant' } }],
    ['an unknown module', { module: 'nothing' }, { code: 'NOT_FOUND' }],
    ['a core module', { module: 'audit' }, { code: 'VALIDATION_FAILED' }],
    ['a limit that is no number', { limits: '{"seats":"3"}' }, { code: 'VALIDATION_FAILED' }],
    ['a limit that would be dropped', { limits: '{"__proto__":1}' }, { code: 'VALIDATION_FAILED' }],
  ])('refuses %s', async (_, change, error) => {
    await expect(grant(change)).rejects.toMatchObject(error);
    expect(await stored()).toEqual([]);
  });

  it.each<[string, Record<string, string>]>([
    ['--tenant', { tenant: 'acme' }],
    ['--valid-from', { 'valid-from': '2026-01-01T00:00:00' }],
    ['--valid-from', { 'valid-from': '2026-01-01T00:00:00.0000001Z' }],
    ['--valid-to', { 'valid-to': '2027-01-01T00:00:00.1234Z' }],
    ['--limits', { limits: 'seats=3' }],
    ['--limits', { limits: '{"seats":1,"seats":2}' }],
    ['--limits', { limits: '{"seats":1.0000000000000001}' }],
    ['--expected-version', { 'expected-version': '0' }],
  ])('names a wrong %s and writes nothing', async (option, change) => {
    const failed = grant(change);
    await expect(failed).rejects.toBeInstanceOf(UsageError);
    await expect(failed).rejects.toThrow(`missing or wrong: ${option};`);
    expect(await stored()).toEqual([]);
  });

  it('takes limits with spaces as they are meant', async () => {
    await grant({ limits: '{ "seats": 3, "max_files": 0 }' });
    expect(await stored()).toEqual([{ version: 1, limits: { seats: 3, max_files: 0 } }]);
  });

  it.each(['--limits={}', '--tenant=00000000-0000-4000-8000-000000000001', '--apply'])(
    'refuses %s given a second time',
    async (again) => {
      const args = [
        ...[`--tenant=${tenantId}`, '--module=sample', '--valid-to=none'],
        ...['--limits={"seats":3}', '--expected-version=none', '--apply', again],
      ];
      await expect(run(args)).rejects.toThrow(
        `given more than once: ${String(again.split('=')[0])}`,
      );
      expect(await stored()).toEqual([]);
    },
  );

  it('wants every option that says what is written, and no other', async () => {
    await expect(run([`--tenant=${tenantId}`, '--module=sample', '--apply'])).rejects.toThrow(
      'missing or wrong: --valid-to, --limits, --expected-version;',
    );
    await expect(run(['--force'])).rejects.toThrow('usage: main.ts set-entitlement');
  });
});
