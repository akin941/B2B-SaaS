/** Roles, grants and assignments: the commands, what they refuse, and what the audit says. */
import type { ScratchDb } from '@aibos/db/test-support';
import { findMigrationRoots } from '@aibos/db/migrate';
import { createScratchDatabase, localConnection, repositoryRoot } from '@aibos/db/test-support';
import {
  archiveRole,
  assignRole,
  createRole,
  memberGrants,
  renameRole,
  revokeRole,
  setRoleGrants,
  type Grant,
  type RoleView,
} from '@aibos/authz';
import { MembershipId, newId } from '@aibos/contracts';
import { archiveNode, moveNode } from '@aibos/organization';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRolesWorld, type RolesWorld, type Tenant } from './support/roles-world.ts';

/** Every migration in a database of its own. */
const migrated = async () => ({
  scratch: await createScratchDatabase({
    migrationRoots: await findMigrationRoots(repositoryRoot),
  }),
  connection: localConnection,
});

let world: RolesWorld<ScratchDb>;
let here: Tenant;
let there: Tenant;

beforeAll(async () => {
  world = await createRolesWorld(await migrated());
  [here, there] = [await world.tenant(), await world.tenant()];
});
afterAll(async () => {
  await world.close();
});

const read: Grant = { permission: 'organization.node.read', scope: 'organization' };
const manage: Grant = { permission: 'organization.node.manage', scope: 'organization' };

const create = (name: string, tenant = here.id, copyOf?: string) =>
  world.inTenant(tenant, (tx, ctx) =>
    createRole.execute(tx, ctx, { name, ...(copyOf && { copyOf }) }),
  );
const setGrants = (role: RoleView, grants: Grant[], tenant = here.id) =>
  world.inTenant(tenant, (tx, ctx) =>
    setRoleGrants.execute(tx, ctx, { id: role.id, expectedVersion: role.version, grants }),
  );
const archive = (role: RoleView) =>
  world.inTenant(here.id, (tx, ctx) =>
    archiveRole.execute(tx, ctx, { id: role.id, expectedVersion: role.version }),
  );
const assign = (
  membershipId: string,
  roleId: string,
  orgNodeId: string | null = null,
  tenant = here.id,
) =>
  world.inTenant(tenant, (tx, ctx) =>
    assignRole.execute(tx, ctx, { membershipId, roleId, orgNodeId }),
  );
const revoke = (id: string) =>
  world.inTenant(here.id, (tx, ctx) => revokeRole.execute(tx, ctx, { id }));
const granted = (membershipId: string) =>
  world.inTenant(here.id, async (tx) =>
    (await memberGrants(tx, MembershipId.parse(membershipId)))
      .map(({ permission, orgNodeId }) => [permission, orgNodeId])
      .sort(),
  );

/** The events of one resource, oldest first. */
const events = (resourceId: string) =>
  world.rows<{ action_key: string; field_changes: unknown[]; actor_id: string }>(
    `SELECT action_key, field_changes, actor_id FROM app.audit_event
     WHERE resource_id = $1 ORDER BY occurred_at`,
    [resourceId],
  );
const refusal = (reason: string, code = 'VALIDATION_FAILED') => ({ code, params: { reason } });

/** As `app_runtime`, in one tenant, with no command in between: what the database alone holds. */
async function raw(tenant: string, text: string, values: unknown[] = []): Promise<number> {
  const client = await world.scratch.connect('app_runtime');
  try {
    await client.query('BEGIN');
    await client.query(`SELECT app.open_tenant_transaction($1, 'system:raw')`, [tenant]);
    const { rowCount } = await client.query(text, values);
    await client.query('COMMIT');
    return rowCount ?? 0;
  } finally {
    await client.end();
  }
}

describe('roles and their grants', () => {
  it('are created, renamed, granted and archived, each with its audit event', async () => {
    const made = await create('Reviewers');
    expect(made).toMatchObject({ presetKey: null, status: 'active', version: 1, grants: [] });
    const withGrants = await setGrants(made, [read, manage]);
    expect(withGrants).toMatchObject({ version: 2, grants: [manage, read] });
    const fewer = await setGrants(withGrants, [read]);
    const renamed = await world.inTenant(here.id, (tx, ctx) =>
      renameRole.execute(tx, ctx, {
        ...{ id: made.id, expectedVersion: fewer.version, name: '  Checkers ' },
        description: 'Text of a person',
      }),
    );
    expect(renamed).toMatchObject({ name: 'Checkers', version: 4, grants: [read] });
    expect(await archive(renamed)).toMatchObject({ status: 'archived', version: 5 });

    const found = await events(made.id);
    expect(found.map(({ action_key }) => action_key)).toEqual(
      ['create', 'set_grants', 'set_grants', 'rename', 'archive'].map((a) => `authz.role.${a}`),
    );
    expect(found[1]?.field_changes).toEqual([
      { field: 'version', old: 1, new: 2 },
      { field: 'grants.organization.node.manage', old: null, new: 'organization' },
      { field: 'grants.organization.node.read', old: null, new: 'organization' },
    ]);
    expect(found[2]?.field_changes).toContainEqual({
      ...{ field: 'grants.organization.node.manage', old: 'organization', new: null },
    });
    // The description is free text of a person: only that it changed.
    expect(found[3]?.field_changes).toContainEqual({ field: 'description', masked: true });
    expect(JSON.stringify(found)).not.toContain('Text of a person');
  });

  it('keep one name among the active ones, compared as the tree compares', async () => {
    const first = await create('Ilık İşler');
    for (const same of ['ılık işler', 'ILIK İŞLER', ' Ilık İşler ']) {
      await expect(create(same)).rejects.toMatchObject(refusal('role.name_taken'));
    }
    await expect(create('a‮b')).rejects.toMatchObject(refusal('role.name'));
    await expect(create('x'.repeat(201))).rejects.toMatchObject(refusal('role.name'));
    // Another tenant may use it, and so may this one once the role is archived.
    await create('Ilık İşler', there.id);
    await archive(first);
    await create('ılık işler');
  });

  it('refuse a change of a version that is gone, or of an archived role', async () => {
    const role = await create('Versions');
    const next = await setGrants(role, [read]);
    await expect(setGrants(role, [manage])).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    const archived = await archive(next);
    await expect(setGrants(archived, [])).rejects.toMatchObject(refusal('role.archived'));
  });

  it('are another tenant`s nowhere', async () => {
    const foreign = await create('Foreign', there.id);
    await expect(setGrants(foreign, [read])).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(create('Copy of foreign', here.id, foreign.id)).rejects.toMatchObject({
      ...{ code: 'NOT_FOUND', params: { field: 'copyOf' } },
    });
  });

  it('are copied without a permission that has been removed since', async () => {
    const source = await setGrants(await create('Source'), [read, manage]);
    const mark = (to: string) =>
      world.superuser.query(
        `UPDATE app.permission SET removed_at = ${to} WHERE key = 'organization.node.manage'`,
      );
    await mark('now()');
    try {
      const copy = await create('Copy', here.id, source.id);
      expect(copy.grants).toEqual([read]);
    } finally {
      await mark('NULL');
    }
  });

  it('split a difference that one event cannot hold', async () => {
    await world.superuser.query(`
      INSERT INTO app.module (key, kind) VALUES ('many', 'optional');
      INSERT INTO app.permission (key, module_key, resource, action, effect, scopes, description)
        SELECT 'many.r' || n || '.read', 'many', 'r' || n, 'read', 'read', '{organization}', 'x'
        FROM generate_series(1, 250) AS n`);
    const role = await create('Many');
    const grants = Array.from({ length: 250 }, (_, n): Grant => ({
      ...{ permission: `many.r${String(n + 1)}.read`, scope: 'organization' },
    }));
    await setGrants(role, grants);
    const written = (await events(role.id)).slice(1);
    expect(written.map(({ field_changes }) => field_changes.length)).toEqual([100, 100, 51]);
  });
});

describe('a grant', () => {
  beforeAll(async () => {
    await world.superuser.query(`
      INSERT INTO app.module (key, kind) VALUES ('gone', 'optional');
      INSERT INTO app.permission
        (key, module_key, resource, action, effect, scopes, description, removed_at)
      VALUES ('gone.thing.read', 'gone', 'thing', 'read', 'read', '{own,organization}', 'x', now())`);
  });

  it.each([
    ['outside the catalogue', 'nobody.thing.read', 'organization', 'role_grant_permission_fkey'],
    ['of a removed permission', 'gone.thing.read', 'organization', 'role_grant_permission_check'],
    ['of a scope not declared', 'organization.node.read', 'own', 'role_grant_permission_check'],
  ])('%s is refused by the command and by the database', async (_, permission, scope, by) => {
    const role = await create(`Refused ${scope} ${permission}`);
    await expect(setGrants(role, [manage, { permission, scope } as Grant])).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      params: { reason: 'role.grant', permission },
    });
    // Nothing of the set was written.
    expect(await world.rows(`SELECT 1 FROM app.role_grant WHERE role_id = $1`, [role.id])).toEqual(
      [],
    );
    const insert = `INSERT INTO app.role_grant (tenant_id, id, role_id, permission_key, scope)
                    VALUES ($1, gen_random_uuid(), $2, $3, $4)`;
    await expect(raw(here.id, insert, [here.id, role.id, permission, scope])).rejects.toMatchObject(
      { constraint: by },
    );
    // The same statement with a permission that is there succeeds.
    expect(
      await raw(here.id, insert, [here.id, role.id, 'organization.node.read', 'organization']),
    ).toBe(1);
  });

  it('is one for a role and a permission, and has no deny', async () => {
    const role = await create('Once');
    await expect(setGrants(role, [read, read])).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    await setGrants(role, [read]);
    await expect(
      raw(
        here.id,
        `INSERT INTO app.role_grant (tenant_id, id, role_id, permission_key, scope)
         VALUES ($1, gen_random_uuid(), $2, 'organization.node.read', 'organization')`,
        [here.id, role.id],
      ),
    ).rejects.toMatchObject({ constraint: 'role_grant_once_key' });
    // A grant is added or removed, never edited.
    await expect(
      raw(here.id, `UPDATE app.role_grant SET scope = scope WHERE role_id = $1`, [role.id]),
    ).rejects.toMatchObject({ code: '42501' });
    const columns = await world.rows<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'app' AND table_name = 'role_grant' ORDER BY 1`,
    );
    expect(columns.map((c) => c.column_name)).toEqual([
      'id',
      'permission_key',
      'role_id',
      'scope',
      'tenant_id',
    ]);
  });
});

describe('an assignment', () => {
  it('is for the whole tenant or a subtree, once each, and says who made it', async () => {
    const role = await create('Held');
    await setGrants(role, [read]);
    const { id: member } = await world.member(here.id);
    const whole = await assign(member, role.id);
    const part = await assign(member, role.id, here.branch);
    await assign(member, role.id, here.department);
    for (const node of [null, here.branch]) {
      await expect(assign(member, role.id, node)).rejects.toMatchObject(
        refusal('role.already_assigned', 'CONFLICT'),
      );
    }
    const [row] = await world.rows<{ assigned_by: string }>(
      `SELECT assigned_by FROM app.role_assignment WHERE id = $1`,
      [whole.id],
    );
    expect(row?.assigned_by).toBe('system:roles-test');
    await expect(
      raw(here.id, `UPDATE app.role_assignment SET org_node_id = NULL`),
    ).rejects.toMatchObject({ code: '42501' });

    await revoke(part.id);
    await expect(revoke(part.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const fields = (old: string | null, next: string | null) => ({ old, new: next });
    expect((await events(part.id)).map((e) => [e.action_key, e.field_changes])).toEqual([
      [
        'authz.assignment.assign',
        [
          { field: 'membershipId', ...fields(null, member) },
          { field: 'orgNodeId', ...fields(null, here.branch) },
          { field: 'roleId', ...fields(null, role.id) },
        ],
      ],
      [
        'authz.assignment.revoke',
        [
          { field: 'membershipId', ...fields(member, null) },
          { field: 'orgNodeId', ...fields(here.branch, null) },
          { field: 'roleId', ...fields(role.id, null) },
        ],
      ],
    ]);
  });

  it('is refused for a member who is inactive, external or of another tenant', async () => {
    const role = await create('Who');
    const inactive = await world.member(here.id, { status: 'inactive' });
    const external = await world.member(here.id, { type: 'external' });
    const foreign = await world.member(there.id);
    await expect(assign(inactive.id, role.id)).rejects.toMatchObject(
      refusal('role.member_inactive'),
    );
    await expect(assign(external.id, role.id)).rejects.toMatchObject(
      refusal('role.member_external'),
    );
    await expect(assign(foreign.id, role.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('is refused on an archived node, of an archived role, and of what is foreign', async () => {
    const role = await create('Where');
    const { id: member } = await world.member(here.id);
    const tenant = await world.tenant();
    await world.inTenant(tenant.id, (tx, ctx) =>
      archiveNode.execute(tx, ctx, { id: tenant.department, expectedVersion: 1 }),
    );
    const theirs = await world.member(tenant.id);
    const local = await create('Local', tenant.id);
    await expect(assign(theirs.id, local.id, tenant.department, tenant.id)).rejects.toMatchObject(
      refusal('role.node_archived'),
    );
    await expect(assign(member, role.id, there.branch)).rejects.toMatchObject({
      ...{ code: 'NOT_FOUND', params: { field: 'orgNodeId' } },
    });
    await expect(assign(member, newId())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const archived = await archive(role);
    await expect(assign(member, archived.id)).rejects.toMatchObject(refusal('role.archived'));
    await expect(
      raw(
        here.id,
        `INSERT INTO app.role_assignment (tenant_id, id, membership_id, role_id)
         VALUES ($1, $2, $3, $4)`,
        [here.id, newId(), member, archived.id],
      ),
    ).rejects.toMatchObject({ constraint: 'role_assignment_active_role_fkey' });
  });

  it('keeps its role from being archived, for the command and for the database', async () => {
    const role = await create('In use');
    const member = await world.member(here.id);
    const held = await assign(member.id, role.id, here.branch);
    await expect(archive(role)).rejects.toMatchObject(refusal('role.assigned'));
    await expect(
      raw(here.id, `UPDATE app.role SET status = 'archived' WHERE id = $1`, [role.id]),
    ).rejects.toMatchObject({ constraint: 'role_assignment_active_role_fkey' });
    await revoke(held.id);
    await archive(role);
  });

  it('follows its subtree when the node moves, and gives nothing when it is archived', async () => {
    const tenant = await world.tenant();
    const role = await create('Moving', tenant.id);
    await setGrants(role, [read], tenant.id);
    const { id: member } = await world.member(tenant.id);
    await assign(member, role.id, tenant.department, tenant.id);
    const given = () =>
      world.inTenant(tenant.id, (tx) => memberGrants(tx, MembershipId.parse(member)));
    expect(await given()).toHaveLength(1);
    await world.inTenant(tenant.id, (tx, ctx) =>
      moveNode.execute(tx, ctx, {
        ...{ id: tenant.department, expectedVersion: 1, newParentId: tenant.root },
      }),
    );
    expect(await given()).toMatchObject([{ orgNodeId: tenant.department }]);
    await world.inTenant(tenant.id, (tx, ctx) =>
      archiveNode.execute(tx, ctx, { id: tenant.department, expectedVersion: 2 }),
    );
    expect(await given()).toEqual([]);
  });

  it('gives no grant of a scope that the permission declares no longer', async () => {
    const role = await create('Narrowed');
    await setGrants(role, [read]);
    const member = await world.member(here.id);
    await assign(member.id, role.id);
    const declare = (scopes: string) =>
      world.superuser.query(
        `UPDATE app.permission SET scopes = '${scopes}' WHERE key = 'organization.node.read'`,
      );
    await declare('{own}');
    try {
      // As after a migration that narrows the scopes and leaves the grants.
      expect(await granted(member.id)).toEqual([]);
    } finally {
      await declare('{organization}');
    }
    expect(await granted(member.id)).toEqual([['organization.node.read', null]]);
  });

  it('gives nothing to an inactive member, and nothing of a removed permission', async () => {
    const role = await create('Reading');
    await setGrants(role, [read, manage]);
    const member = await world.member(here.id);
    await assign(member.id, role.id);
    expect(await granted(member.id)).toEqual([
      ['organization.node.manage', null],
      ['organization.node.read', null],
    ]);
    const set = (table: string, value: string, id: string, column = 'id') =>
      world.superuser.query(`UPDATE ${table} SET ${value} WHERE ${column} = $1`, [id]);
    await set('app.permission', 'removed_at = now()', 'organization.node.manage', 'key');
    expect(await granted(member.id)).toEqual([['organization.node.read', null]]);
    await set('app.permission', 'removed_at = NULL', 'organization.node.manage', 'key');
    await set('app.membership', `status = 'inactive'`, member.id);
    expect(await granted(member.id)).toEqual([]);
  });
});
