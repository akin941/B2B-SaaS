/**
 * Random sequences of the commands that change roles, assignments and memberships: whatever is
 * refused or done, a tenant that has had an owner keeps one, no preset role changes, no inactive or
 * external member is given a role, and no assignment is there twice. The sequence comes from a
 * seed, which a failure names.
 */
import type { ScratchDb } from '@aibos/db/test-support';
import { findMigrationRoots } from '@aibos/db/migrate';
import { createScratchDatabase, localConnection, repositoryRoot } from '@aibos/db/test-support';
import {
  archiveRole,
  assignRole,
  createRole,
  renameRole,
  revokeRole,
  setRoleGrants,
  SYSTEM_PRESETS,
  type Grant,
} from '@aibos/authz';
import { MembershipId } from '@aibos/contracts';
import { setMembershipStatus } from '@aibos/identity';
import { archiveNode } from '@aibos/organization';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

/** Mulberry32: the same numbers for the same seed. */
function random(seed: number): (below: number) => number {
  let state = seed >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
  };
}

const GRANTS: readonly Grant[] = [
  { permission: 'organization.node.read', scope: 'organization' },
  { permission: 'organization.node.manage', scope: 'organization' },
  { permission: 'authz.role.manage', scope: 'organization' },
];

/** Refusals that a command is allowed to give; anything else fails the test. */
const REFUSALS = new Set(['VALIDATION_FAILED', 'CONFLICT', 'NOT_FOUND', 'VERSION_CONFLICT']);

interface State {
  roles: { id: string; version: number; preset_key: string | null }[];
  assignments: { id: string }[];
  members: { id: string; version: number; status: 'active' | 'inactive' }[];
  nodes: { id: string; version: number }[];
}

const SEEDS = [1, 2, 3, 4, 5, 6];
const STEPS = 150;
/** Refusals of the owner rule, over all sequences: without one the rule was never met. */
let lastOwner = 0;
/** Assignments to an inactive member that were refused for that. */
let inactiveMet = 0;

describe('random sequences of commands', () => {
  it.each(SEEDS)('keep the invariants (seed %i)', async (seed) => {
    const next = random(seed);
    const tenant = await world.tenant();
    await world.sync();
    const first = await world.member(tenant.id);
    for (let i = 0; i < 2; i += 1) await world.member(tenant.id);
    await world.member(tenant.id, { type: 'external' });
    await world.member(tenant.id, { status: 'inactive' });

    const state = async (): Promise<State> => {
      const of = <R extends object>(columns: string, table: string) =>
        world.rows<R>(`SELECT ${columns} FROM app.${table} WHERE tenant_id = $1 ORDER BY id`, [
          tenant.id,
        ]);
      return {
        roles: await of('id, version, preset_key', 'role'),
        assignments: await of('id', 'role_assignment'),
        members: await of('id, version, status', 'membership'),
        nodes: await of('id, version', 'org_node'),
      };
    };
    const presets = () =>
      world.rows(
        `SELECT r.preset_key, r.name, r.status, r.version,
           array_agg(g.permission_key || ':' || g.scope ORDER BY g.permission_key) AS grants
         FROM app.role AS r
         JOIN app.role_grant AS g ON g.tenant_id = r.tenant_id AND g.role_id = r.id
         WHERE r.tenant_id = $1 AND r.preset_key IS NOT NULL
         GROUP BY r.id, r.preset_key, r.name, r.status, r.version ORDER BY 1`,
        [tenant.id],
      );
    const declared = await presets();
    expect(declared).toHaveLength(SYSTEM_PRESETS.length);

    const [ownerRole] = await world.rows<{ id: string }>(
      `SELECT id FROM app.role WHERE tenant_id = $1 AND preset_key = 'owner'`,
      [tenant.id],
    );
    await world.inTenant(tenant.id, (tx, ctx) =>
      assignRole.execute(tx, ctx, {
        ...{ membershipId: first.id, roleId: ownerRole?.id ?? '', orgNodeId: null },
      }),
    );
    const done: Record<string, number> = {};
    let refused = 0;
    for (let step = 0; step < STEPS; step += 1) {
      const now = await state();
      const pick = <T>(list: readonly T[]): T => {
        const found = list[next(list.length)];
        if (found === undefined) throw new Error('nothing to pick');
        return found;
      };
      // The owner preset more often than chance, so that the rule is met.
      const role = () =>
        next(3) === 0 ? pick(now.roles.filter((r) => r.preset_key === 'owner')) : pick(now.roles);
      // Mostly one who can be given a role, or few sequences would assign anything.
      const assignee = () => {
        const active = now.members.filter((m) => m.status === 'active');
        return next(4) === 0 ? pick(now.members) : pick(active);
      };
      const node = () => (next(2) === 0 ? null : pick(now.nodes).id);
      const version = (actual: number) => (next(8) === 0 ? actual + 1 : actual);

      const operation = pick([
        'assign',
        'assign',
        'assign',
        'assignInactive',
        'revoke',
        'revoke',
        'revoke',
        'deactivate',
        'activate',
        'create',
        'grants',
        'rename',
        'archive',
        'node',
      ] as const);
      if (operation === 'revoke' && now.assignments.length === 0) continue;
      const inactive = now.members.filter((m) => m.status === 'inactive');
      if (operation === 'assignInactive' && inactive.length === 0) continue;
      /** Whom a command of this step would give a role. */
      let given: State['members'][number] | undefined;
      let reason: string | undefined;
      try {
        await world.inTenant(tenant.id, async (tx, ctx) => {
          if (operation === 'assign' || operation === 'assignInactive') {
            given = operation === 'assign' ? assignee() : pick(inactive);
            await assignRole.execute(tx, ctx, {
              ...{ membershipId: given.id, roleId: role().id, orgNodeId: node() },
            });
          } else if (operation === 'revoke') {
            await revokeRole.execute(tx, ctx, { id: pick(now.assignments).id });
          } else if (operation === 'deactivate' || operation === 'activate') {
            const member = pick(now.members);
            await setMembershipStatus(
              ...[tx, ctx, MembershipId.parse(member.id), version(member.version)],
              operation === 'activate' ? 'active' : 'inactive',
            );
          } else if (operation === 'create') {
            await createRole.execute(tx, ctx, { name: `Role ${String(next(6))}` });
          } else if (operation === 'node') {
            const target = pick(now.nodes);
            await archiveNode.execute(tx, ctx, {
              ...{ id: target.id, expectedVersion: target.version },
            });
          } else {
            const target = role();
            const at = { id: target.id, expectedVersion: version(target.version) };
            if (operation === 'grants') {
              const grants = GRANTS.filter(() => next(2) === 0);
              await setRoleGrants.execute(tx, ctx, { ...at, grants });
            } else if (operation === 'rename') {
              await renameRole.execute(tx, ctx, { ...at, name: `Role ${String(next(6))}` });
            } else await archiveRole.execute(tx, ctx, at);
          }
        });
        done[operation] = (done[operation] ?? 0) + 1;
        // Whoever was given a role was active when it was given.
        expect(given?.status, `seed ${String(seed)}, step ${String(step)}`).not.toBe('inactive');
      } catch (error) {
        const { code, params } = error as { code?: string; params?: { reason?: string } };
        reason = params?.reason;
        if (!REFUSALS.has(code ?? '')) throw error;
        refused += 1;
        if (params?.reason === 'role.last_owner') lastOwner += 1;
        if (operation === 'assignInactive' && reason === 'role.member_inactive') inactiveMet += 1;
      }

      const [counts] = await world.rows<{ owners: number; bad: number; twice: number }>(
        `SELECT
           (SELECT count(*)::int FROM app.role_assignment AS a
            JOIN app.role AS r ON r.tenant_id = a.tenant_id AND r.id = a.role_id
            JOIN app.membership AS m ON m.tenant_id = a.tenant_id AND m.id = a.membership_id
            WHERE a.tenant_id = $1 AND r.preset_key = 'owner' AND a.org_node_id IS NULL
              AND m.status = 'active') AS owners,
           (SELECT count(*)::int FROM app.role_assignment AS a
            JOIN app.role AS r ON r.tenant_id = a.tenant_id AND r.id = a.role_id
            JOIN app.membership AS m ON m.tenant_id = a.tenant_id AND m.id = a.membership_id
            WHERE a.tenant_id = $1 AND (r.status <> 'active' OR m.type <> 'internal')) AS bad,
           (SELECT count(*)::int - count(DISTINCT (membership_id, role_id, org_node_id))::int
            FROM app.role_assignment WHERE tenant_id = $1) AS twice`,
        [tenant.id],
      );
      const where = `seed ${String(seed)}, step ${String(step)}, ${operation}`;
      expect(counts?.owners, where).toBeGreaterThan(0);
      expect(counts, where).toMatchObject({ bad: 0, twice: 0 });
    }
    expect(await presets()).toEqual(declared);
    // A sequence that did nothing, or was never refused, would prove nothing.
    expect(done['assign']).toBeGreaterThan(3);
    expect(done['revoke']).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(3);
  });

  it('have met the owner rule and an inactive assignee', () => {
    expect(lastOwner).toBeGreaterThan(0);
    expect(inactiveMet).toBeGreaterThan(0);
  });
});
