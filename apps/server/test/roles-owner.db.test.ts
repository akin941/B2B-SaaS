/**
 * A tenant keeps an owner: whichever way the last one would go, one writer or two at once, through
 * the commands or past them. And the other things that two writers do at once.
 */
import type { ScratchDb } from '@aibos/db/test-support';
import { findMigrationRoots } from '@aibos/db/migrate';
import { createScratchDatabase, localConnection, repositoryRoot } from '@aibos/db/test-support';
import {
  assignRole,
  createRole,
  revokeRole,
  setRoleGrants,
  type AssignmentView,
} from '@aibos/authz';
import { MembershipId, newId, type AppError } from '@aibos/contracts';
import { setMembershipStatus } from '@aibos/identity';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRolesWorld, type RolesWorld, type Tenant } from './support/roles-world.ts';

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

type Client = Awaited<ReturnType<ScratchDb['connect']>>;

let tenant: Tenant;
let owner: string;
beforeEach(async () => {
  tenant = await world.tenant();
  await world.sync();
  const [role] = await world.rows<{ id: string }>(
    `SELECT id FROM app.role WHERE tenant_id = $1 AND preset_key = 'owner'`,
    [tenant.id],
  );
  owner = role?.id ?? '';
});

const LAST = { code: 'CONFLICT', params: { reason: 'role.last_owner' } };
const assign = (membershipId: string, orgNodeId: string | null = null, roleId = owner) =>
  world.inTenant(tenant.id, (tx, ctx) =>
    assignRole.execute(tx, ctx, { membershipId, roleId, orgNodeId }),
  );
const revoke = (assignment: AssignmentView) =>
  world.inTenant(tenant.id, (tx, ctx) => revokeRole.execute(tx, ctx, { id: assignment.id }));
const deactivate = (membershipId: string, version = 1) =>
  world.inTenant(tenant.id, (tx, ctx) =>
    setMembershipStatus(tx, ctx, MembershipId.parse(membershipId), version, 'inactive'),
  );
/** A member who holds the owner preset for the whole tenant. */
async function anOwner() {
  const member = await world.member(tenant.id);
  return { ...member, assignment: await assign(member.id) };
}
/** The members who count as owners, read past every policy. */
const owners = async () =>
  (
    await world.rows<{ id: string }>(
      `SELECT m.id FROM app.role_assignment AS a
       JOIN app.membership AS m ON m.tenant_id = a.tenant_id AND m.id = a.membership_id
       JOIN app.app_user AS u ON u.id = m.user_id
       WHERE a.tenant_id = $1 AND a.role_id = $2 AND a.org_node_id IS NULL
         AND m.status = 'active' AND u.status = 'active'`,
      [tenant.id, owner],
    )
  ).map(({ id }) => id);

const DELETE = `DELETE FROM app.role_assignment WHERE id = $1`;
const DEACTIVATE = `UPDATE app.membership SET status = 'inactive' WHERE id = $1`;

/** A transaction of `app_runtime` in the tenant, held open for the other one to meet. */
async function open(isolation = 'READ COMMITTED'): Promise<Client> {
  const client = await world.scratch.connect('app_runtime');
  await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
  await client.query(`SELECT app.open_tenant_transaction($1, 'system:raw')`, [tenant.id]);
  return client;
}
async function inTwo(work: (one: Client, two: Client) => Promise<void>): Promise<void> {
  const [one, two] = [await open(), await open()];
  try {
    await work(one, two);
  } finally {
    await Promise.all([one.end(), two.end()]);
  }
}

describe('the last owner of a tenant', () => {
  it('cannot be revoked, deactivated or moved to a subtree', async () => {
    const only = await anOwner();
    await expect(revoke(only.assignment)).rejects.toMatchObject(LAST);
    await expect(deactivate(only.id)).rejects.toMatchObject(LAST);
    // Moved: held for the branch as well, and then not for the whole tenant any more.
    await assign(only.id, tenant.branch);
    await expect(revoke(only.assignment)).rejects.toMatchObject(LAST);
    await expect(deactivate(only.id)).rejects.toMatchObject(LAST);
    expect(await owners()).toEqual([only.id]);
    await expect(
      world.rows(`SELECT 1 FROM app.membership WHERE id = $1 AND status = 'active'`, [only.id]),
    ).resolves.toHaveLength(1);
  });

  it('can go once there is another', async () => {
    const [first, second] = [await anOwner(), await anOwner()];
    await revoke(first.assignment);
    await expect(revoke(second.assignment)).rejects.toMatchObject(LAST);
    await assign(first.id);
    await deactivate(second.id);
    expect(await owners()).toEqual([first.id]);
  });

  it('is not helped by one who cannot act, or who holds it for a subtree', async () => {
    const [only, inactive, disabled] = [await anOwner(), await anOwner(), await anOwner()];
    const part = await world.member(tenant.id);
    await assign(part.id, tenant.branch);
    await deactivate(inactive.id);
    await world.superuser.query(`UPDATE app.app_user SET status = 'disabled' WHERE id = $1`, [
      disabled.userId,
    ]);
    await expect(revoke(only.assignment)).rejects.toMatchObject(LAST);
    await expect(deactivate(only.id)).rejects.toMatchObject(LAST);
    // Those who do not count may go while one who does remains.
    await revoke(disabled.assignment);
    await revoke(inactive.assignment);
  });

  it('keeps the assignment of an only owner whose account is disabled', async () => {
    const only = await anOwner();
    await world.superuser.query(`UPDATE app.app_user SET status = 'disabled' WHERE id = $1`, [
      only.userId,
    ]);
    // Nothing to come back to once the account is enabled again, were it removed.
    await expect(revoke(only.assignment)).rejects.toMatchObject(LAST);
    await expect(deactivate(only.id)).rejects.toMatchObject(LAST);
    const next = await anOwner();
    await revoke(only.assignment);
    expect(await owners()).toEqual([next.id]);
  });

  it('does not stand in the way of a member who is no owner', async () => {
    await anOwner();
    const other = await world.member(tenant.id);
    const [member] = await world.rows<{ id: string }>(
      `SELECT id FROM app.role WHERE tenant_id = $1 AND preset_key = 'member'`,
      [tenant.id],
    );
    const held = await assign(other.id, null, member?.id);
    await revoke(held);
    await deactivate(other.id);
  });

  it('is held by the database past the commands, and only by its triggers', async () => {
    const only = await anOwner();
    const attempts: [string, unknown[]][] = [
      [DELETE, [only.assignment.id]],
      [`DELETE FROM app.role_assignment`, []],
      [DEACTIVATE, [only.id]],
    ];
    for (const [text, values] of attempts) {
      const client = await open();
      try {
        await expect(client.query(text, values)).rejects.toMatchObject({
          ...{ code: '23001', constraint: 'tenant_last_owner' },
        });
      } finally {
        await client.end();
      }
    }
    // Both statements succeed without the triggers: nothing else refuses them.
    const triggers = (how: 'ENABLE' | 'DISABLE') =>
      world.superuser.query(`
        ALTER TABLE app.role_assignment ${how} TRIGGER role_assignment_keeps_owner;
        ALTER TABLE app.membership ${how} TRIGGER membership_keeps_owner`);
    await triggers('DISABLE');
    try {
      for (const [text, values] of attempts) {
        const client = await open();
        try {
          expect((await client.query(text, values)).rowCount).toBe(1);
          await client.query('ROLLBACK');
        } finally {
          await client.end();
        }
      }
    } finally {
      await triggers('ENABLE');
    }
  });

  it('is not lost to one statement that takes the assignment and the membership', async () => {
    const only = await anOwner();
    const client = await open();
    try {
      // Each trigger sees what the other half of the statement has done.
      await expect(
        client.query(
          `WITH gone AS (DELETE FROM app.role_assignment WHERE id = $1)
           UPDATE app.membership SET status = 'inactive' WHERE id = $2`,
          [only.assignment.id, only.id],
        ),
      ).rejects.toMatchObject({ constraint: 'tenant_last_owner' });
    } finally {
      await client.end();
    }
    expect(await owners()).toEqual([only.id]);
  });

  it('is not lost where an assignment of an inactive member is removed meanwhile', async () => {
    const [x, y] = [await anOwner(), await anOwner()];
    await deactivate(x.id);
    await inTwo(async (one, two) => {
      await one.query(DELETE, [x.assignment.id]);
      // Both commit while the first is open: the one comes back, the other goes.
      await world.superuser.query(`UPDATE app.membership SET status = 'active' WHERE id = $1`, [
        x.id,
      ]);
      const second = two
        .query(DEACTIVATE, [y.id])
        .then(() => two.query('COMMIT'))
        .catch((error: unknown) => error);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await one.query('COMMIT');
      expect(await second).toMatchObject({ constraint: 'tenant_last_owner' });
    });
    expect(await owners()).toEqual([y.id]);
  });

  it('is what the assignment of one who cannot act waits for', async () => {
    const only = await anOwner();
    const away = await anOwner();
    await deactivate(away.id);
    await revoke(away.assignment);
    // With no acting owner, the assignment of an inactive member does not go either.
    await world.superuser.query(`UPDATE app.app_user SET status = 'disabled' WHERE id = $1`, [
      only.userId,
    ]);
    const other = await world.member(tenant.id, { status: 'inactive' });
    const id = newId();
    await world.superuser.query(
      `INSERT INTO app.role_assignment (tenant_id, id, membership_id, role_id, assigned_by)
       VALUES ($1, $2, $3, $4, 'system:test')`,
      [tenant.id, id, other.id, owner],
    );
    await expect(revoke({ ...only.assignment, id })).rejects.toMatchObject(LAST);
  });

  it('is not taken away under an older snapshot', async () => {
    const first = await anOwner();
    await anOwner();
    const client = await open('REPEATABLE READ');
    try {
      await expect(client.query(DELETE, [first.assignment.id])).rejects.toThrow(
        'read committed alone',
      );
    } finally {
      await client.end();
    }
  });
});

describe('two writers at once', () => {
  it('cannot each remove the other owner', async () => {
    const [a, b] = [await anOwner(), await anOwner()];
    await inTwo(async (one, two) => {
      await one.query(DELETE, [a.assignment.id]);
      // The first has not committed: the second would still see the other one. It may not look.
      await expect(two.query(DELETE, [b.assignment.id])).rejects.toMatchObject({
        constraint: 'tenant_owner_busy',
      });
      await one.query('COMMIT');
    });
    await expect(revoke(b.assignment)).rejects.toMatchObject(LAST);
    expect(await owners()).toEqual([b.id]);
  });

  it('cannot remove one owner and deactivate the other', async () => {
    const [a, b] = [await anOwner(), await anOwner()];
    await inTwo(async (one, two) => {
      await one.query(DELETE, [a.assignment.id]);
      // The one who remains is locked until the first ends: the deactivation waits, and then the
      // trigger sees what has committed.
      const second = two.query(DEACTIVATE, [b.id]).catch((error: unknown) => error);
      await one.query('COMMIT');
      expect(await second).toMatchObject({ constraint: 'tenant_last_owner' });
    });
    expect(await owners()).toEqual([b.id]);
  });

  it('cannot remove an owner while another is being deactivated', async () => {
    const [a, b] = [await anOwner(), await anOwner()];
    await inTwo(async (one, two) => {
      await one.query(DEACTIVATE, [b.id]);
      await expect(two.query(DELETE, [a.assignment.id])).rejects.toMatchObject({
        constraint: 'tenant_owner_busy',
      });
      await one.query('COMMIT');
    });
    expect(await owners()).toEqual([a.id]);
  });

  it('cannot count on a member whose deactivation has not committed', async () => {
    const only = await anOwner();
    const next = await world.member(tenant.id);
    await inTwo(async (one, two) => {
      // No owner yet, so nothing stands in the way of this one.
      await one.query(DEACTIVATE, [next.id]);
      // Past the command, which would wait for the member and then refuse.
      await two.query(
        `INSERT INTO app.role_assignment (tenant_id, id, membership_id, role_id)
         VALUES ($1, $2, $3, $4)`,
        [tenant.id, newId(), next.id, owner],
      );
      // Their row is locked and their state not known: refused, to be asked again.
      await expect(two.query(DELETE, [only.assignment.id])).rejects.toMatchObject({
        constraint: 'tenant_owner_busy',
      });
      await one.query('COMMIT');
    });
    expect(await owners()).toEqual([only.id]);
  });

  it('keeps the one who is counted on as they are until it ends', async () => {
    const [a, b] = [await anOwner(), await anOwner()];
    await inTwo(async (one, two) => {
      await one.query(DELETE, [a.assignment.id]);
      // The row of the owner who remains is locked until the first one ends.
      const waiting = two.query(`UPDATE app.membership SET version = 9 WHERE id = $1`, [b.id]);
      const raced = await Promise.race([
        waiting.then(() => 'done'),
        new Promise((resolve) => setTimeout(resolve, 300, 'waiting')),
      ]);
      expect(raced).toBe('waiting');
      await one.query('COMMIT');
      await waiting;
    });
  });

  it('end with an owner, whichever of the commands come first', async () => {
    for (let round = 0; round < 8; round += 1) {
      tenant = await world.tenant();
      await world.sync();
      const [role] = await world.rows<{ id: string }>(
        `SELECT id FROM app.role WHERE tenant_id = $1 AND preset_key = 'owner'`,
        [tenant.id],
      );
      owner = role?.id ?? '';
      const [a, b] = [await anOwner(), await anOwner()];
      const results = await Promise.allSettled(
        round % 2 === 0
          ? [revoke(a.assignment), revoke(b.assignment)]
          : [deactivate(a.id), revoke(b.assignment)],
      );
      // At most one goes through. Both may be told to ask again: each saw the other at work.
      const through = results.filter((r) => r.status === 'fulfilled').length;
      expect(through).toBeLessThanOrEqual(1);
      for (const result of results) {
        if (result.status === 'fulfilled') continue;
        const { code, params } = result.reason as AppError;
        // "The last owner" is said only when the other one has gone.
        expect(
          code === 'VERSION_CONFLICT' ||
            (through === 1 && params?.['reason'] === 'role.last_owner'),
          `${code} ${String(params?.['reason'])}`,
        ).toBe(true);
      }
      expect(await owners()).toHaveLength(2 - through);
    }
  });

  it('give the same assignment once', async () => {
    const member = await world.member(tenant.id);
    for (const node of [null, tenant.branch]) {
      const results = await Promise.allSettled([assign(member.id, node), assign(member.id, node)]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const lost = results.find((r) => r.status === 'rejected');
      expect(lost?.reason).toMatchObject({ params: { reason: 'role.already_assigned' } });
    }
  });

  it('change a role once for a version, and take one name once', async () => {
    const create = (name: string) =>
      world.inTenant(tenant.id, (tx, ctx) => createRole.execute(tx, ctx, { name }));
    const named = await Promise.allSettled([create('Same'), create('SAME')]);
    expect(named.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(named.find((r) => r.status === 'rejected')?.reason).toMatchObject({
      params: { reason: 'role.name_taken' },
    });
    const role = await create('Contended');
    const set = () =>
      world.inTenant(tenant.id, (tx, ctx) =>
        setRoleGrants.execute(tx, ctx, {
          ...{ id: role.id, expectedVersion: 1 },
          grants: [{ permission: 'organization.node.read', scope: 'organization' }],
        }),
      );
    const changed = await Promise.allSettled([set(), set()]);
    expect(changed.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(changed.find((r) => r.status === 'rejected')?.reason).toMatchObject({
      code: 'VERSION_CONFLICT',
    });
  });

  it('give up where the roles of the tenant stay locked', async () => {
    const holder = await open();
    try {
      await holder.query(`SELECT app.try_lock_tenant_topic('authz.roles')`);
      const started = performance.now();
      await expect(
        world.inTenant(tenant.id, (tx, ctx) => createRole.execute(tx, ctx, { name: 'Late' })),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      expect(performance.now() - started).toBeGreaterThan(900);
      expect(performance.now() - started).toBeLessThan(5_000);
    } finally {
      await holder.end();
    }
  });
});
