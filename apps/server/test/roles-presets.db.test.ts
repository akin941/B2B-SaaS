/**
 * The system presets: made at provisioning and by the synchronisation of a deploy, offered and never
 * applied when a version adds to one, and not edited.
 */
import type { ScratchDb } from '@aibos/db/test-support';
import { findMigrationRoots } from '@aibos/db/migrate';
import { createScratchDatabase, localConnection, repositoryRoot } from '@aibos/db/test-support';
import { recordPlatformAudit } from '@aibos/audit';
import {
  archiveRole,
  catalogueOf,
  createPresetRoles,
  createRole,
  definePermissions,
  presetOffer,
  renameRole,
  setRoleGrants,
  SYSTEM_PRESETS,
  takePresetGrants,
  type Grant,
  type RoleView,
} from '@aibos/authz';
import { newId } from '@aibos/contracts';
import { provisionTenant } from '@aibos/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CATALOGUE, DECLARATIONS } from '../src/catalogue.ts';
import { writeCatalogue } from '../src/sync-catalogue.ts';
import { createRolesWorld, type RolesWorld } from './support/roles-world.ts';

/** Every migration in a database of its own. */
const migrated = async () => ({
  scratch: await createScratchDatabase({
    migrationRoots: await findMigrationRoots(repositoryRoot),
  }),
  connection: localConnection,
});

let world: RolesWorld<ScratchDb>;
beforeAll(async () => {
  world = await createRolesWorld(await migrated());
});
afterAll(async () => {
  await world.close();
});

const read: Grant = { permission: 'organization.node.read', scope: 'organization' };
const manage: Grant = { permission: 'organization.node.manage', scope: 'organization' };
const refusal = (reason: string) => ({ code: 'VALIDATION_FAILED', params: { reason } });

const create = (name: string, tenant: string, copyOf?: string) =>
  world.inTenant(tenant, (tx, ctx) =>
    createRole.execute(tx, ctx, { name, ...(copyOf && { copyOf }) }),
  );
const presetRole = async (tenant: string, key: string): Promise<string> => {
  const [role] = await world.rows<{ id: string }>(
    `SELECT id FROM app.role WHERE tenant_id = $1 AND preset_key = $2`,
    [tenant, key],
  );
  return role?.id ?? '';
};
const events = (resourceId: string) =>
  world.rows<{ action_key: string; actor_id: string; field_changes: unknown[] }>(
    `SELECT action_key, actor_id, field_changes FROM app.audit_event
     WHERE resource_id = $1 ORDER BY occurred_at`,
    [resourceId],
  );
/** The preset roles of a tenant with all that they hold. */
const presetsOf = (tenant: string) =>
  world.rows<{ preset_key: string; name: string; version: number; grants: string[] }>(
    `SELECT r.preset_key, r.name, r.version,
       array_agg(g.permission_key || ':' || g.scope ORDER BY g.permission_key) AS grants
     FROM app.role AS r
     JOIN app.role_grant AS g ON g.tenant_id = r.tenant_id AND g.role_id = r.id
     WHERE r.tenant_id = $1 AND r.preset_key IS NOT NULL
     GROUP BY r.id, r.preset_key, r.name, r.version ORDER BY 1`,
    [tenant],
  );
const declared = SYSTEM_PRESETS.map((preset) => ({
  preset_key: preset.key,
  name: preset.name,
  version: 1,
  grants: preset.grants.map(({ permission, scope }) => `${permission}:${scope}`).sort(),
})).sort((a, b) => (a.preset_key < b.preset_key ? -1 : 1));

describe('the declared presets', () => {
  it('name permissions of the catalogue with scopes that they declare', () => {
    for (const { key, grants } of SYSTEM_PRESETS) {
      for (const { permission, scope } of grants) {
        expect(CATALOGUE.find(permission)?.scopes, `${key}: ${permission}`).toContain(scope);
      }
    }
  });

  it('give the owner every permission of the whole catalogue', () => {
    const owner = SYSTEM_PRESETS[0]?.grants.map((g) => g.permission).sort();
    expect(owner).toEqual(CATALOGUE.permissions.map((p) => p.key as string).sort());
  });
});

describe('provisioning and the synchronisation', () => {
  it('make the same preset roles, without a holder, and audit them', async () => {
    const provisioned = await provisionTenant(
      world.db,
      {
        record: (entry) => world.auth.withAuthTx((tx) => recordPlatformAudit(tx, entry)),
        lost: (error) => {
          throw error;
        },
      },
      { slug: `t-${newId()}`, name: 'Synthetic', locale: 'en', baseCurrency: 'EUR' },
    );
    const existing = await world.tenant();
    expect(await presetsOf(existing.id)).toEqual([]);
    const lines = await world.sync();
    expect(lines).toEqual(SYSTEM_PRESETS.map((p) => `added preset role ${p.key} in 1 tenant(s)`));
    for (const tenant of [provisioned.id, existing.id]) {
      expect(await presetsOf(tenant)).toEqual(declared);
      const [event] = await events(await presetRole(tenant, 'member'));
      expect(event?.action_key).toBe('authz.role.create');
      expect(event?.field_changes).toEqual(
        expect.arrayContaining([
          { field: 'presetKey', old: null, new: 'member' },
          { field: 'name', old: null, new: 'Member' },
          { field: 'grants.organization.node.read', old: null, new: 'organization' },
        ]),
      );
    }
    expect((await events(await presetRole(existing.id, 'owner')))[0]?.actor_id).toBe(
      'system:catalogue-sync',
    );
    expect(await world.rows('SELECT 1 FROM app.role_assignment')).toEqual([]);
    expect(await world.sync()).toEqual(['the catalogue is up to date']);
    // Forced row-level security is back after the synchronisation lifted it.
    expect(
      await world.rows(
        `SELECT oid::regclass::text FROM pg_class
         WHERE relnamespace = 'app'::regnamespace AND relrowsecurity AND NOT relforcerowsecurity`,
      ),
    ).toEqual([]);
  });

  it('leave a role of the tenant that has a preset`s name, and name the preset apart', async () => {
    const tenant = await world.tenant();
    await create('OWNER', tenant.id);
    await world.sync();
    const [owner] = await presetsOf(tenant.id).then((rows) =>
      rows.filter((row) => row.preset_key === 'owner'),
    );
    expect(owner?.name).toMatch(/^Owner \(owner [0-9a-f]{8}\)$/);
  });

  it('change no role that is there, whatever the preset says now', async () => {
    const tenant = await world.tenant();
    await world.sync();
    const before = await presetsOf(tenant.id);
    const newer = SYSTEM_PRESETS.map((preset) =>
      preset.key === 'member' ? { ...preset, grants: [...preset.grants, manage] } : preset,
    );
    const [holders] = await world.rows<{ count: number }>(
      `SELECT count(*)::int AS count FROM app.role WHERE preset_key = 'member'`,
    );
    // Said, so that somebody can take it over; applied to nobody.
    expect(await world.sync(newer)).toEqual([
      `preset role member: ${String(holders?.count)} tenant(s) hold less than this version ` +
        'declares; takePresetGrants applies it',
    ]);
    expect(await presetsOf(tenant.id)).toEqual(before);
  });
});

describe('a preset role', () => {
  it('is copied, and is not edited', async () => {
    const tenant = await world.tenant();
    await world.sync();
    const id = await presetRole(tenant.id, 'manager');
    const copy = await create('Branch managers', tenant.id, id);
    expect(copy.presetKey).toBeNull();
    expect(copy.grants).toHaveLength(5);
    const at = { id, expectedVersion: 1 };
    for (const attempt of [
      world.inTenant(tenant.id, (tx, ctx) =>
        setRoleGrants.execute(tx, ctx, { ...at, grants: [read] }),
      ),
      world.inTenant(tenant.id, (tx, ctx) => renameRole.execute(tx, ctx, { ...at, name: 'x' })),
      world.inTenant(tenant.id, (tx, ctx) => archiveRole.execute(tx, ctx, at)),
    ]) {
      await expect(attempt).rejects.toMatchObject(refusal('role.preset_fixed'));
    }
    await expect(create('MANAGER', tenant.id)).rejects.toMatchObject(refusal('role.name_taken'));
  });

  it('takes over what this version declares when somebody asks', async () => {
    const tenant = await world.tenant();
    await world.sync();
    const id = await presetRole(tenant.id, 'member');
    // As a tenant whose preset was made by an older version: it holds less, and one thing else.
    await world.superuser.query(
      `DELETE FROM app.role_grant
       WHERE role_id = $1 AND permission_key = 'organization.node.read'`,
      [id],
    );
    await world.superuser.query(
      `INSERT INTO app.role_grant (tenant_id, id, role_id, permission_key, scope)
       VALUES ($1, gen_random_uuid(), $2, 'organization.node.manage', 'organization')`,
      [tenant.id, id],
    );
    const [, , member] = SYSTEM_PRESETS;
    if (!member) throw new Error('no member preset');
    const held: RoleView['grants'] = [
      { permission: 'platform.tenant.read', scope: 'organization' },
      manage,
    ];
    expect(presetOffer(member, held)).toEqual({ added: [read], removed: [manage] });
    const taken = await world.inTenant(tenant.id, (tx, ctx) =>
      takePresetGrants.execute(tx, ctx, { id, expectedVersion: 1 }),
    );
    expect(taken.grants).toEqual([
      { permission: 'organization.node.read', scope: 'organization' },
      { permission: 'platform.tenant.read', scope: 'organization' },
    ]);
    expect((await events(id)).at(-1)?.action_key).toBe('authz.role.take_preset');
    const own = await create('Own', tenant.id);
    await expect(
      world.inTenant(tenant.id, (tx, ctx) =>
        takePresetGrants.execute(tx, ctx, { id: own.id, expectedVersion: 1 }),
      ),
    ).rejects.toMatchObject(refusal('role.not_preset'));
  });

  it('widens no grant when a later version adds a scope', async () => {
    const tenant = await world.tenant();
    await world.sync();
    const before = await presetsOf(tenant.id);
    const wider = catalogueOf([
      ...DECLARATIONS.filter(({ module }) => module !== 'organization'),
      definePermissions({
        module: 'organization',
        entities: [
          {
            ...{ resource: 'node', table: 'app.org_node', scopes: ['own', 'organization'] },
            actions: [
              { action: 'read', effect: 'read', description: 'Read the organization tree' },
              { action: 'manage', effect: 'write', description: 'Change the organization tree' },
            ],
          },
        ],
      }),
    ]);
    const lines: string[] = [];
    await writeCatalogue(
      localConnection({ role: 'app_owner', database: world.scratch.name }),
      (line) => lines.push(line),
      wider,
    );
    expect(lines).toContain('permission organization.node.read: scope own added');
    expect(await presetsOf(tenant.id)).toEqual(before);
  });
});

describe('the two writers of preset roles', () => {
  /** Its own database: the synchronisation here declares a module that the product has not. */
  let other: RolesWorld<ScratchDb>;
  beforeAll(async () => {
    other = await createRolesWorld(await migrated());
  });
  afterAll(async () => {
    await other.close();
  });

  const MANY = 230;
  const big = definePermissions({
    module: 'big',
    entities: Array.from({ length: MANY }, (_, n) => ({
      ...{ resource: `r${String(n + 1)}`, table: `app.big_${String(n + 1)}` },
      ...{ scopes: ['organization' as const] },
      actions: [{ action: 'read', effect: 'read' as const, description: 'x' }],
    })),
  });
  const preset = {
    ...{ key: 'big', name: 'Big', description: 'More grants than one event holds' },
    grants: big.permissions.map(({ key }) => ({
      ...{ permission: key, scope: 'organization' as const },
    })),
  };

  /** What a tenant was given, without the ids and the time, which differ. */
  const written = async (tenant: string) => ({
    role: await other.rows(
      `SELECT preset_key, name, description, status, version FROM app.role WHERE tenant_id = $1`,
      [tenant],
    ),
    grants: await other.rows(
      `SELECT permission_key, scope FROM app.role_grant WHERE tenant_id = $1
       ORDER BY permission_key COLLATE "C"`,
      [tenant],
    ),
    events: await other.rows<{ field_changes: unknown[] }>(
      `SELECT actor_type, action_key, action_version, resource_type, outcome, reason,
         on_behalf_of, content_refs, idempotency_key, field_changes
       FROM app.audit_event WHERE tenant_id = $1
       ORDER BY jsonb_array_length(field_changes) DESC, field_changes::text`,
      [tenant],
    ),
  });

  it('write the same role, grants and audit, also past what one event holds', async () => {
    const bySync = await other.tenant();
    await writeCatalogue(
      localConnection({ role: 'app_owner', database: other.scratch.name }),
      () => undefined,
      catalogueOf([...DECLARATIONS, big]),
      {},
      [preset],
    );
    const byCommand = await other.tenant();
    await other.inTenant(byCommand.id, (tx, ctx) => createPresetRoles(tx, ctx, [preset]));

    const expected = await written(byCommand.id);
    expect(expected.events.map((event) => event.field_changes.length)).toEqual([100, 100, 35]);
    expect(await written(bySync.id)).toEqual(expected);
  });
});

describe('a synchronisation that cannot have the tables of the tenants', () => {
  /** Its own database: the catalogue of the shared one has been widened above. */
  let locked: RolesWorld<ScratchDb>;
  beforeAll(async () => {
    locked = await createRolesWorld(await migrated());
  });
  afterAll(async () => {
    await locked.close();
  });

  /** One permission more: were anything written, it would be there. */
  const larger = catalogueOf([
    ...DECLARATIONS,
    definePermissions({
      module: 'extra',
      entities: [
        {
          ...{ resource: 'thing', table: 'app.extra_thing', scopes: ['organization'] },
          actions: [{ action: 'read', effect: 'read', description: 'x' }],
        },
      ],
    }),
  ]);
  const synchronise = (lockWaitMs?: number) =>
    writeCatalogue(
      localConnection({ role: 'app_owner', database: locked.scratch.name }),
      () => undefined,
      larger,
      lockWaitMs === undefined ? {} : { lockWaitMs },
    ).then(
      () => 'written',
      (error: unknown) => (error as Error).message,
    );
  const nothingWritten = async () => {
    expect(await locked.rows(`SELECT 1 FROM app.module WHERE key = 'extra'`)).toEqual([]);
  };
  /** Until the synchronisation stands in the queue for a table. */
  const waiting = async () => {
    for (let left = 200; left > 0; left -= 1) {
      const found = await locked.rows(
        `SELECT 1 FROM pg_locks WHERE NOT granted AND relation = 'app.role'::regclass`,
      );
      if (found.length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('the synchronisation never waited');
  };

  it('gives up after two seconds, so that the application is not kept behind it', async () => {
    const reader = await locked.scratch.connect('superuser');
    try {
      await reader.query('BEGIN');
      await reader.query('SELECT count(*) FROM app.tenant');
      const started = performance.now();
      const result = await synchronise();
      expect(performance.now() - started).toBeLessThan(10_000);
      expect(result).toBe(
        'The catalogue was not synchronised, nothing was changed: gave up after 2000 ms ' +
          'waiting for a lock on the tables of the tenants. Run it again',
      );
      await nothingWritten();
      // A caller that waits less than that is not made to wait longer, and the text says so.
      expect(await synchronise(500)).toContain('gave up after 500 ms waiting');
    } finally {
      await reader.end();
    }
  }, 90_000);

  it('says the same where it is the one that a deadlock ends', async () => {
    const application = await locked.scratch.connect('superuser');
    try {
      await application.query('BEGIN');
      await application.query('SELECT count(*) FROM app.role');
      const result = synchronise();
      // It holds app.tenant and waits for app.role: asking for app.tenant now closes the circle.
      await waiting();
      await application.query('SELECT count(*) FROM app.tenant');
      expect(await result).toBe(
        'The catalogue was not synchronised, nothing was changed: a deadlock with a transaction ' +
          'of the application on the tables of the tenants. Run it again',
      );
      await nothingWritten();
    } finally {
      await application.end();
    }
  }, 90_000);
});
