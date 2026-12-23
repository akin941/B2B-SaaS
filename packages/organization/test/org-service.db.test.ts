/**
 * The commands, the query and `getSubtreeIds` against the seeded fixture, and two changes at once.
 * Where two overlap, the overlap is real and ordered: one transaction is held open with its change
 * done until the other one is seen waiting for a lock.
 */
import { Secret } from '@aibos/config';
import { newId, TenantId, type AppError, type TenantContext } from '@aibos/contracts';
import type { Db, TenantTx } from '@aibos/db';
import { createDb, issueTenantContext } from '@aibos/db/bootstrap';
import { createScratchDatabase, localConnection } from '@aibos/db/test-support';
import { buildTwoTenantFixture } from '@aibos/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  archiveNode,
  createNode,
  getSubtreeIds,
  moveNode,
  readTree,
  renameNode,
  type NodeView,
  type OrgNodeType,
} from '../src/index.ts';

async function openWorld(poolSize = 4) {
  const template = process.env['AIBOS_SEEDED_TEMPLATE'];
  if (template === undefined) throw new Error('No seeded template: run with the global setup');
  const scratch = await createScratchDatabase({ template: { name: template } });
  const target = { role: 'app_runtime', database: scratch.name, via: 'pooler' } as const;
  const { host = '', port = 0, user = '', password } = localConnection(target);
  const secret = new Secret(password as string);
  const db: Db = await createDb({
    ...{ host, port, user, database: scratch.name, password: secret, poolSize },
  });
  const superuser = await scratch.connect('superuser');
  const fixture = buildTwoTenantFixture();

  const tenant = (key: 'acme_demo' | 'borea_demo') => {
    const found = fixture.tenants.find((t) => t.key === key);
    if (!found) throw new Error('no such tenant');
    const id = TenantId.parse(found.id);
    const contextOf = (): TenantContext =>
      issueTenantContext(db, {
        tenantId: id,
        actor: { type: 'system', name: 'org-test' },
        requestId: newId(),
      });
    const inTx = <T>(
      work: (tx: TenantTx, ctx: TenantContext) => Promise<T>,
      ctx = contextOf(),
    ): Promise<T> => db.withTenantTx(ctx, (tx) => work(tx, ctx));
    /** The id of the fixture node of this name. */
    const node = (name: string): string => {
      const match = fixture.orgNodes.find((n) => n.tenantId === id && n.name === name);
      if (!match) throw new Error(`no node ${name}`);
      return match.id;
    };
    const create = (
      type: OrgNodeType,
      parentId: string | null,
      name = `${type} ${newId()}`,
    ): Promise<NodeView> =>
      inTx((tx, ctx) => createNode.execute(tx, ctx, { type, parentId, name }));
    const rename = (id: string, expectedVersion: number, name: string) =>
      inTx((tx, ctx) => renameNode.execute(tx, ctx, { id, expectedVersion, name }));
    const move = (id: string, expectedVersion: number, newParentId: string | null) =>
      inTx((tx, ctx) => moveNode.execute(tx, ctx, { id, expectedVersion, newParentId }));
    const archive = (id: string, expectedVersion: number) =>
      inTx((tx, ctx) => archiveNode.execute(tx, ctx, { id, expectedVersion }));
    return { id, contextOf, inTx, node, create, rename, move, archive };
  };

  /** Every stored node, of every tenant. */
  const stored = async () =>
    (
      await superuser.query<{
        tenant_id: string;
        id: string;
        type: OrgNodeType;
        name: string;
        status: string;
        parent_id: string | null;
        parent_type: string | null;
        version: number;
      }>('SELECT * FROM app.org_node ORDER BY tenant_id, id')
    ).rows;

  /** No active node below an archived one. */
  const orphans = async () =>
    (
      await superuser.query<{ id: string }>(
        `SELECT child.id FROM app.org_node AS child JOIN app.org_node AS parent
           ON parent.tenant_id = child.tenant_id AND parent.id = child.parent_id
         WHERE child.status = 'active' AND parent.status = 'archived'`,
      )
    ).rows;

  /**
   * Until this many transactions of this database wait for a lock: in the database for a row, or
   * between two tries for the tree lock, which is never queued for.
   */
  const waiting = async (count = 1): Promise<void> => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const { rows } = await superuser.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = $1 AND (wait_event_type = 'Lock' OR
           (state = 'idle in transaction' AND query LIKE '%pg_try_advisory_xact_lock%'))`,
        [scratch.name],
      );
      if ((rows[0]?.n ?? 0) >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`${String(count)} statements never waited for a lock`);
  };

  return {
    ...{ db, superuser, fixture, tenant, stored, orphans, waiting, scratch },
    close: async () => {
      await db.close();
      await superuser.end();
      await scratch.drop();
    },
  };
}

type World = Awaited<ReturnType<typeof openWorld>>;

/** An `AppError` with this code, and for a refused rule this reason. */
async function rejectsWith(
  call: Promise<unknown>,
  code: AppError['code'],
  reason?: string,
): Promise<void> {
  await expect(call).rejects.toMatchObject({
    name: 'AppError',
    code,
    params: reason === undefined ? undefined : { reason },
  });
}

let world: World;
let acme: ReturnType<World['tenant']>;
let borea: ReturnType<World['tenant']>;

beforeAll(async () => {
  world = await openWorld();
  acme = world.tenant('acme_demo');
  borea = world.tenant('borea_demo');
});

afterAll(async () => {
  await world.close();
});

const storedNode = async (id: string) => (await world.stored()).find((node) => node.id === id);

const events = async (resourceId: string) =>
  (
    await world.superuser.query<{
      action_key: string;
      action_version: number;
      resource_type: string;
      outcome: string;
      actor_id: string;
      field_changes: unknown;
    }>(
      `SELECT action_key, action_version, resource_type, outcome, actor_id, field_changes
       FROM app.audit_event WHERE resource_id = $1 ORDER BY occurred_at, id`,
      [resourceId],
    )
  ).rows;

const eventCount = async () =>
  (await world.superuser.query<{ n: number }>('SELECT count(*)::int AS n FROM app.audit_event'))
    .rows[0]?.n;

/** Refused with this error, and neither the tree nor the audit is any different. */
async function refusedUnchanged(
  call: () => Promise<unknown>,
  code: Parameters<typeof rejectsWith>[1],
  reason?: string,
) {
  const before = [await world.stored(), await eventCount()];
  await rejectsWith(call(), code, reason);
  expect([await world.stored(), await eventCount()]).toEqual(before);
}

describe('organization.node.create', () => {
  it('builds legal entity, branch, department and team', async () => {
    const root = await acme.create('legal_entity', null, 'Second Entity');
    const branch = await acme.create('branch', root.id);
    const department = await acme.create('department', branch.id);
    const team = await acme.create('team', department.id);
    expect(team).toMatchObject({
      type: 'team',
      parentId: department.id,
      status: 'active',
      version: 1,
    });
    expect((await storedNode(team.id))?.parent_type).toBe('department');
    expect(root.parentId).toBeNull();
  });

  it.each<[OrgNodeType, OrgNodeType]>([
    ['department', 'legal_entity'],
    ['team', 'legal_entity'],
    ['team', 'branch'],
  ])('creates a %s directly under a %s, skipping levels', async (type, parentType) => {
    const parent = {
      legal_entity: acme.node('Demo Tüzel Kişiliği'),
      branch: acme.node('Kuzey Şube'),
      department: acme.node('Destek'),
      team: acme.node('Cedar Ekibi'),
    }[parentType];
    await expect(acme.create(type, parent)).resolves.toMatchObject({ type, parentId: parent });
  });

  const TYPES = ['legal_entity', 'branch', 'department', 'team'] as const;
  const PARENT = {
    legal_entity: 'Demo Tüzel Kişiliği',
    branch: 'Kuzey Şube',
    department: 'Destek',
    team: 'Cedar Ekibi',
  };
  // Every child type under a parent type that does not rank strictly above it.
  const WRONG = TYPES.flatMap((type, rank) =>
    TYPES.filter((_, parentRank) => parentRank >= rank).map((parent) => [type, parent] as const),
  );

  it('has ten wrong pairs in its matrix', () => {
    expect(WRONG).toHaveLength(10);
  });

  it.each(WRONG)('refuses a %s under a %s', async (type, parentType) => {
    const parent = acme.node(PARENT[parentType]);
    await refusedUnchanged(() => acme.create(type, parent), 'VALIDATION_FAILED', 'org.parent_rank');
  });

  it.each(['branch', 'department', 'team'] as const)('refuses a %s at the top', async (type) => {
    await refusedUnchanged(
      () => acme.create(type, null),
      'VALIDATION_FAILED',
      'org.parent_required',
    );
  });

  it('keeps tax number and country on a legal entity, trimmed, and nowhere else', async () => {
    const root = await acme.inTx((tx, ctx) =>
      createNode.execute(tx, ctx, {
        ...{ type: 'legal_entity', parentId: null, name: 'Taxed Entity' },
        ...{ taxNumber: '  INVALID-TAX-9 ', country: ' TR ' },
      }),
    );
    const { rows } = await world.superuser.query(
      'SELECT tax_number, country FROM app.org_node WHERE id = $1',
      [root.id],
    );
    expect(rows).toEqual([{ tax_number: 'INVALID-TAX-9', country: 'TR' }]);
    const create = (extra: object, type: OrgNodeType = 'legal_entity') =>
      acme.inTx((tx, ctx) =>
        createNode.execute(tx, ctx, {
          type,
          parentId: type === 'legal_entity' ? null : root.id,
          name: `n ${newId()}`,
          ...extra,
        }),
      );
    for (const [extra, reason, type] of [
      [{ taxNumber: 'x' }, 'org.legal_entity_only', 'branch'],
      [{ country: 'TR' }, 'org.legal_entity_only', 'branch'],
      [{ taxNumber: '   ' }, 'org.tax_number'],
      [{ taxNumber: 'a\u0000b' }, 'org.tax_number'],
      [{ taxNumber: 'x'.repeat(51) }, 'org.tax_number'],
      [{ country: 'tr' }, 'org.country'],
      [{ country: 'Turkey' }, 'org.country'],
      [{ taxNumber: 'x'.repeat(100_000) }, 'org.tax_number'],
      [{ country: 'x'.repeat(100_000) }, 'org.country'],
    ] as const) {
      await refusedUnchanged(() => create(extra, type), 'VALIDATION_FAILED', reason);
    }
  });

  it('refuses a node of another tenant as one that does not exist', async () => {
    const answers = [];
    for (const parent of [borea.node('Kuzey Şube'), newId()]) {
      const error: unknown = await acme.create('team', parent).catch((thrown: unknown) => thrown);
      answers.push(error);
      await refusedUnchanged(() => acme.create('team', parent), 'NOT_FOUND');
      // Not the rank of what is there: a legal entity under a foreign node says nothing either.
      await refusedUnchanged(() => acme.create('legal_entity', parent), 'NOT_FOUND');
    }
    expect(answers[0]).toEqual(answers[1]);
  });

  it('refuses an input that does not fit, naming the fields and no value', async () => {
    const call = acme.inTx((tx, ctx) =>
      createNode.execute(tx, ctx, { type: 'squad', parentId: 'x', name: 'n' } as never),
    );
    await expect(call).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      params: { fields: 'type,parentId' },
    });
  });
});

describe('names', () => {
  it('are stored trimmed and composed', async () => {
    const team = await acme.create('team', acme.node('Saha'), '  Bakim s\u0327  ');
    expect(team.name).toBe('Bakim ş');
    expect((await storedNode(team.id))?.name).toBe('Bakim ş');
  });

  it.each(['', '   ', 'a\nb', 'a\u200Bb', 'a\u202Eb', 'x'.repeat(201), 'x'.repeat(100_000)])(
    'refuses %j at creation and at renaming',
    async (name) => {
      const delta = acme.node('Delta Ekibi');
      await refusedUnchanged(
        () => acme.create('team', acme.node('Saha'), name),
        'VALIDATION_FAILED',
        'org.name',
      );
      await refusedUnchanged(() => acme.rename(delta, 1, name), 'VALIDATION_FAILED', 'org.name');
    },
  );

  it('are not shared by two active siblings, whatever the case', async () => {
    const parent = (await acme.create('branch', acme.node('Demo Tüzel Kişiliği'))).id;
    const sales = await acme.create('department', parent, 'Satış');
    const heat = await acme.create('department', parent, 'ısı');
    for (const name of ['Satış', 'SATIŞ', ' satış ', 'ISI', 'Satıs\u0327']) {
      await refusedUnchanged(
        () => acme.create('department', parent, name),
        'VALIDATION_FAILED',
        'org.name_taken',
      );
    }
    await refusedUnchanged(
      () => acme.rename(heat.id, 1, 'SATIŞ'),
      'VALIDATION_FAILED',
      'org.name_taken',
    );
    // A node may change the case of its own name, and another parent may have the same.
    await expect(acme.rename(sales.id, 1, 'SATIŞ')).resolves.toMatchObject({ name: 'SATIŞ' });
    await expect(
      acme.create('department', acme.node('Güney Şube'), 'Satış'),
    ).resolves.toBeDefined();
    const mover = await acme.create('department', acme.node('Güney Şube'), 'Isı');
    await refusedUnchanged(
      () => acme.move(mover.id, 1, parent),
      'VALIDATION_FAILED',
      'org.name_taken',
    );
  });

  it('are not shared by two legal entities, and are free again after archiving', async () => {
    const root = await acme.create('legal_entity', null, 'Liman');
    await refusedUnchanged(
      () => acme.create('legal_entity', null, 'LİMAN'),
      'VALIDATION_FAILED',
      'org.name_taken',
    );
    // Another tenant's names are no concern of this one.
    await expect(borea.create('legal_entity', null, 'Liman')).resolves.toBeDefined();
    await acme.archive(root.id, 1);
    await expect(acme.create('legal_entity', null, 'Liman')).resolves.toBeDefined();
  });
});

describe('organization.node.rename', () => {
  it('changes the name and counts the version up', async () => {
    const team = await acme.create('team', acme.node('Saha'), 'Old Name');
    await expect(acme.rename(team.id, 1, 'New Name')).resolves.toEqual({
      ...team,
      name: 'New Name',
      version: 2,
    });
    expect(await storedNode(team.id)).toMatchObject({ name: 'New Name', version: 2 });
  });

  it('refuses a stale version and changes nothing', async () => {
    const team = await acme.create('team', acme.node('Saha'));
    await acme.rename(team.id, 1, `renamed ${team.id}`);
    for (const expected of [1, 3]) {
      await refusedUnchanged(() => acme.rename(team.id, expected, 'x'), 'VERSION_CONFLICT');
      await refusedUnchanged(
        () => acme.move(team.id, expected, acme.node('Destek')),
        'VERSION_CONFLICT',
      );
      await refusedUnchanged(() => acme.archive(team.id, expected), 'VERSION_CONFLICT');
    }
  });

  it('answers for a foreign node as for none, whatever version is named', async () => {
    const foreign = borea.node('Delta Ekibi');
    for (const id of [foreign, newId()]) {
      for (const version of [1, 7]) {
        await refusedUnchanged(() => acme.rename(id, version, 'x'), 'NOT_FOUND');
        await refusedUnchanged(() => acme.move(id, version, acme.node('Destek')), 'NOT_FOUND');
        await refusedUnchanged(() => acme.archive(id, version), 'NOT_FOUND');
      }
    }
  });

  it('takes an id written in upper case', async () => {
    const team = await acme.create('team', acme.node('Saha'));
    await expect(acme.rename(team.id.toUpperCase(), 1, `u ${team.id}`)).resolves.toMatchObject({
      id: team.id,
    });
  });
});

describe('organization.node.move', () => {
  it('moves a node with its subtree, and reads the parent type from the parent', async () => {
    const north = (await borea.create('branch', borea.node('Demo Tüzel Kişiliği'))).id;
    const department = await borea.create('department', north);
    const team = await borea.create('team', department.id);
    const south = borea.node('Güney Şube');
    await expect(borea.move(department.id, 1, south)).resolves.toMatchObject({
      parentId: south,
      version: 2,
    });
    expect(await storedNode(team.id)).toMatchObject({ parent_id: department.id, version: 1 });
    const under = await borea.inTx((tx) => getSubtreeIds(tx, south));
    expect(under).toContain(team.id);
    expect(await borea.inTx((tx) => getSubtreeIds(tx, north))).toEqual([north]);
    // To a parent of another type: the stored parent type follows.
    const root = borea.node('Demo Tüzel Kişiliği');
    await borea.move(department.id, 2, root);
    expect(await storedNode(department.id)).toMatchObject({
      ...{ parent_id: root, parent_type: 'legal_entity', version: 3 },
    });
  });

  it('refuses a parent that does not rank above, its own descendant included', async () => {
    const delivery = acme.node('Delivery');
    for (const parent of [delivery, acme.node('Atlas Ekibi'), acme.node('Destek')]) {
      await refusedUnchanged(
        () => acme.move(delivery, 1, parent),
        'VALIDATION_FAILED',
        'org.parent_rank',
      );
    }
    await refusedUnchanged(
      () => acme.move(acme.node('Kuzey Şube'), 1, delivery),
      'VALIDATION_FAILED',
      'org.parent_rank',
    );
  });

  it('never moves a legal entity, and leaves nothing else without a parent', async () => {
    const root = acme.node('Demo Tüzel Kişiliği');
    for (const parent of [null, acme.node('Kuzey Şube'), root]) {
      await refusedUnchanged(
        () => acme.move(root, 1, parent),
        'VALIDATION_FAILED',
        'org.root_fixed',
      );
    }
    await refusedUnchanged(
      () => acme.move(acme.node('Delivery'), 1, null),
      'VALIDATION_FAILED',
      'org.parent_required',
    );
  });

  it('refuses a node of another tenant as the new parent, as one that does not exist', async () => {
    for (const parent of [borea.node('Güney Şube'), newId()]) {
      await refusedUnchanged(() => acme.move(acme.node('Delivery'), 1, parent), 'NOT_FOUND');
    }
  });
});

describe('organization.node.archive', () => {
  /** A member whose home is the node, written as no command of this package can. */
  async function member(nodeId: string, status: 'active' | 'inactive') {
    const userId = newId();
    await world.superuser.query(
      `INSERT INTO app.app_user (id, email, display_name, status)
       VALUES ($1, $2, 'Synthetic Person', 'active')`,
      [userId, `${userId}@example.test`],
    );
    await world.superuser.query(
      `INSERT INTO app.membership (tenant_id, id, user_id, type, status, home_node_id)
       VALUES ($1, $2, $3, 'internal', $4, $5)`,
      [acme.id, newId(), userId, status, nodeId],
    );
  }

  it('refuses a node with active children', async () => {
    await refusedUnchanged(
      () => acme.archive(acme.node('Destek'), 1),
      'VALIDATION_FAILED',
      'org.has_active_children',
    );
  });

  it('refuses the home node of an active membership', async () => {
    await refusedUnchanged(
      () => acme.archive(acme.node('Delta Ekibi'), 1),
      'VALIDATION_FAILED',
      'org.has_active_members',
    );
  });

  it('archives a node whose members and children are all gone', async () => {
    const department = await acme.create('department', acme.node('Güney Şube'));
    const team = await acme.create('team', department.id);
    await member(team.id, 'inactive');
    await expect(acme.archive(team.id, 1)).resolves.toMatchObject({
      status: 'archived',
      version: 2,
    });
    await expect(acme.archive(department.id, 1)).resolves.toMatchObject({ status: 'archived' });
  });

  it('leaves an archived node readable and unchangeable, and without new children', async () => {
    const department = await acme.create('department', acme.node('Güney Şube'), 'Closed Dept');
    const team = await acme.create('team', acme.node('Saha'), 'Stays');
    await acme.archive(department.id, 1);
    for (const call of [
      () => acme.rename(department.id, 2, 'x'),
      () => acme.move(department.id, 2, acme.node('Kuzey Şube')),
      () => acme.archive(department.id, 2),
    ]) {
      await refusedUnchanged(call, 'VALIDATION_FAILED', 'org.node_archived');
    }
    await refusedUnchanged(
      () => acme.create('team', department.id),
      'VALIDATION_FAILED',
      'org.parent_archived',
    );
    await refusedUnchanged(
      () => acme.move(team.id, 1, department.id),
      'VALIDATION_FAILED',
      'org.parent_archived',
    );
    const read = (includeArchived?: boolean) =>
      acme.inTx((tx, ctx) =>
        readTree.execute(tx, ctx, includeArchived === undefined ? {} : { includeArchived }),
      );
    const byDefault = (await read()).nodes;
    expect(byDefault.map(({ id }) => id)).not.toContain(department.id);
    expect(byDefault.every(({ status }) => status === 'active')).toBe(true);
    expect((await read(false)).nodes).toEqual(byDefault);
    expect((await read(true)).nodes).toContainEqual({
      ...department,
      status: 'archived',
      version: 2,
    });
  });
});

describe('the audit', () => {
  it('has one event per command, with old and new values', async () => {
    const north = acme.node('Kuzey Şube');
    const south = acme.node('Güney Şube');
    const created = await acme.create('department', north, 'Audited');
    await acme.rename(created.id, 1, 'Audited Too');
    await acme.move(created.id, 2, south);
    await acme.archive(created.id, 3);
    const rows = await events(created.id);
    expect(rows.map((row) => row.action_key)).toEqual(
      ['create', 'rename', 'move', 'archive'].map((verb) => `organization.node.${verb}`),
    );
    for (const row of rows) {
      expect(row).toMatchObject({
        ...{ action_version: 1, resource_type: 'org_node', outcome: 'succeeded' },
        actor_id: 'system:org-test',
      });
    }
    expect(rows.map((row) => row.field_changes)).toEqual([
      [
        { field: 'name', old: null, new: 'Audited' },
        { field: 'parentId', old: null, new: north },
        { field: 'status', old: null, new: 'active' },
        { field: 'type', old: null, new: 'department' },
        { field: 'version', old: null, new: 1 },
      ],
      [
        { field: 'name', old: 'Audited', new: 'Audited Too' },
        { field: 'version', old: 1, new: 2 },
      ],
      [
        { field: 'parentId', old: north, new: south },
        { field: 'version', old: 2, new: 3 },
      ],
      [
        { field: 'status', old: 'active', new: 'archived' },
        { field: 'version', old: 3, new: 4 },
      ],
    ]);
    console.log(`audit row of a move: ${JSON.stringify(rows[2])}`);
  });

  it('says of a tax number only that it was set', async () => {
    const root = await acme.inTx((tx, ctx) =>
      createNode.execute(tx, ctx, {
        ...{ type: 'legal_entity', parentId: null, name: 'Masked Entity' },
        ...{ taxNumber: 'INVALID-TAX-SECRET', country: 'TR' },
      }),
    );
    const [row] = await events(root.id);
    expect(row?.field_changes).toContainEqual({ field: 'taxNumber', masked: true });
    expect(row?.field_changes).toContainEqual({ field: 'country', old: null, new: 'TR' });
    expect(JSON.stringify(row)).not.toContain('INVALID-TAX-SECRET');
  });

  it('has none after a command that the caller rolled back', async () => {
    const team = await acme.create('team', acme.node('Saha'));
    const before = [await world.stored(), await eventCount()];
    const call = acme.inTx(async (tx, ctx) => {
      await renameNode.execute(tx, ctx, { id: team.id, expectedVersion: 1, name: 'never' });
      throw new Error('after the command');
    });
    await expect(call).rejects.toThrow('after the command');
    expect([await world.stored(), await eventCount()]).toEqual(before);
  });

  it.each([false, true])(
    'takes the change back where it cannot be written (error swallowed: %s)',
    async (swallowed) => {
      const team = await acme.create('team', acme.node('Saha'));
      const before = await world.stored();
      await world.superuser.query('REVOKE INSERT ON app.audit_event FROM app_runtime');
      try {
        const call = acme.inTx(async (tx, ctx) => {
          const done = archiveNode.execute(tx, ctx, { id: team.id, expectedVersion: 1 });
          await (swallowed ? done.catch(() => undefined) : done);
        });
        await expect(call).rejects.toThrow();
        expect(await world.stored()).toEqual(before);
      } finally {
        await world.superuser.query(
          `GRANT INSERT (tenant_id, id, actor_type, on_behalf_of, action_key, action_version,
             resource_type, resource_id, outcome, reason, field_changes, content_refs, request_id,
             idempotency_key) ON app.audit_event TO app_runtime`,
        );
      }
    },
  );

  it('commits nothing for a context that the transaction was not opened with', async () => {
    const team = await acme.create('team', acme.node('Saha'));
    const before = [await world.stored(), await eventCount()];
    const call = acme.inTx((tx) =>
      renameNode.execute(tx, acme.contextOf(), { id: team.id, expectedVersion: 1, name: 'n' }),
    );
    await expect(call).rejects.toMatchObject({ problem: 'context' });
    expect([await world.stored(), await eventCount()]).toEqual(before);
  });
});

describe('getSubtreeIds', () => {
  it.each<['acme_demo' | 'borea_demo', string, string[]]>([
    [
      'acme_demo',
      'Kuzey Şube',
      ['Delivery', 'Destek', 'Atlas Ekibi', 'Boreal Ekibi', 'Cedar Ekibi'],
    ],
    ['borea_demo', 'Güney Şube', ['Saha', 'Delta Ekibi']],
  ])('gives the branch of %s: %s and what is below it', async (key, name, below) => {
    // A database that no other test has changed.
    const fresh = await openWorld();
    try {
      const tenant = fresh.tenant(key);
      const ids = await tenant.inTx((tx) => getSubtreeIds(tx, tenant.node(name)));
      expect(ids[0]).toBe(tenant.node(name));
      expect(ids.toSorted()).toEqual([name, ...below].map(tenant.node).toSorted());
    } finally {
      await fresh.close();
    }
  });

  it('gives nothing for a node of another tenant or of none', async () => {
    for (const id of [borea.node('Kuzey Şube'), newId()]) {
      expect(await acme.inTx((tx) => getSubtreeIds(tx, id))).toEqual([]);
    }
  });

  it('refuses text that is no id before it asks the database', async () => {
    await acme.inTx(async (tx) => {
      for (const id of ['', 'x', `${acme.node('Saha')}0`, "' OR true --"]) {
        await expect(getSubtreeIds(tx, id)).rejects.toMatchObject({
          code: 'VALIDATION_FAILED',
          params: { fields: 'nodeId' },
        });
      }
      // No statement failed: the transaction goes on.
      expect(await getSubtreeIds(tx, acme.node('Delta Ekibi'))).toHaveLength(1);
    });
  });

  it('keeps archived nodes', async () => {
    const department = await acme.create('department', acme.node('Güney Şube'));
    await acme.archive(department.id, 1);
    expect(await acme.inTx((tx) => getSubtreeIds(tx, acme.node('Güney Şube')))).toContain(
      department.id,
    );
  });

  it('fails loudly on a tree that no constraint let in', async () => {
    const broken = await openWorld();
    try {
      const tenant = broken.tenant('acme_demo');
      const [branch, team] = [tenant.node('Kuzey Şube'), tenant.node('Atlas Ekibi')];
      // Only the superuser can store a cycle: without the rank check and the parent key.
      await broken.superuser.query(
        `ALTER TABLE app.org_node DROP CONSTRAINT org_node_rank_check,
           DROP CONSTRAINT org_node_parent_fkey`,
      );
      await broken.superuser.query('UPDATE app.org_node SET parent_id = $1 WHERE id = $2', [
        team,
        branch,
      ]);
      await expect(tenant.inTx((tx) => getSubtreeIds(tx, branch))).rejects.toThrow(
        'deeper than its ranks allow',
      );
    } finally {
      await broken.close();
    }
  });
});

describe('the database behind the service', () => {
  // The red control of the service's checks: without them the same pairs are still refused.
  const insert = (parentName: string, type: OrgNodeType, parentType: OrgNodeType) =>
    acme.inTx((tx) =>
      sql`INSERT INTO app.org_node (tenant_id, id, type, name, parent_id, parent_type)
          VALUES (${acme.id}, ${newId()}, ${type}, ${newId()}, ${acme.node(parentName)},
                  ${parentType})`.execute(tx),
    );

  it('refuses a wrong pair that goes round the service', async () => {
    await expect(insert('Atlas Ekibi', 'branch', 'team')).rejects.toMatchObject({
      constraint: 'org_node_rank_check',
    });
    await expect(insert('Atlas Ekibi', 'team', 'department')).rejects.toMatchObject({
      constraint: 'org_node_parent_fkey',
    });
  });
});

type Work = (tx: TenantTx, ctx: TenantContext) => Promise<unknown>;

/**
 * Runs `first` and keeps its transaction open, starts `second`, and commits the first once the
 * second waits for a lock. A second that does not wait fails the test.
 */
async function overlapped<T>(first: Work, second: () => Promise<T>) {
  const done = Promise.withResolvers<undefined>();
  const commit = Promise.withResolvers<undefined>();
  const held = acme.inTx(async (tx, ctx) => {
    await first(tx, ctx);
    done.resolve(undefined);
    await commit.promise;
  });
  await Promise.race([done.promise, held]);
  const later = second();
  // Heard at once: it may settle before it is looked at.
  const outcome = Promise.allSettled([later]);
  try {
    await world.waiting();
  } finally {
    commit.resolve(undefined);
  }
  await held;
  await outcome;
  return later;
}

const north = (): string => acme.node('Kuzey Şube');
const south = (): string => acme.node('Güney Şube');

const createUnder =
  (parentId: string): Work =>
  (tx, ctx) =>
    createNode.execute(tx, ctx, { type: 'team', parentId, name: `held ${newId()}` });
const moveTo =
  (id: string, newParentId: string, expectedVersion = 1): Work =>
  (tx, ctx) =>
    moveNode.execute(tx, ctx, { id, newParentId, expectedVersion });
const archiving =
  (id: string): Work =>
  (tx, ctx) =>
    archiveNode.execute(tx, ctx, { id, expectedVersion: 1 });

const department = async (parent = north()) => (await acme.create('department', parent)).id;
const team = async (parent = north()) => (await acme.create('team', parent)).id;

describe('a child against the archiving of its parent', () => {
  it('created first: the archiving is refused', async () => {
    const parent = await department();
    await rejectsWith(
      overlapped(createUnder(parent), () => acme.archive(parent, 1)),
      'VALIDATION_FAILED',
      'org.has_active_children',
    );
    expect(await world.orphans()).toEqual([]);
  });

  it('archived first: the creation is refused', async () => {
    const parent = await department();
    await rejectsWith(
      overlapped(archiving(parent), () => acme.create('team', parent)),
      'VALIDATION_FAILED',
      'org.parent_archived',
    );
    expect(await world.orphans()).toEqual([]);
  });

  it('moved there first: the archiving is refused', async () => {
    const [parent, child] = [await department(), await team()];
    await rejectsWith(
      overlapped(moveTo(child, parent), () => acme.archive(parent, 1)),
      'VALIDATION_FAILED',
      'org.has_active_children',
    );
    expect(await world.orphans()).toEqual([]);
  });

  it('archived before the move: the move is refused', async () => {
    const [parent, child] = [await department(), await team()];
    await rejectsWith(
      overlapped(archiving(parent), () => acme.move(child, 1, parent)),
      'VALIDATION_FAILED',
      'org.parent_archived',
    );
    expect(await world.orphans()).toEqual([]);
  });

  it('never leaves an active child below an archived parent, in 20 unordered rounds', async () => {
    const outcomes = { created: 0, archived: 0 };
    for (let round = 0; round < 20; round += 1) {
      const parent = await department();
      const create = () => acme.create('team', parent);
      const archive = () => acme.archive(parent, 1);
      // Either may be first.
      const calls = round % 2 === 0 ? [create(), archive()] : [archive(), create()].reverse();
      const results = await Promise.allSettled(calls);
      const won = results.map(({ status }) => status === 'fulfilled');
      expect(won.filter(Boolean)).toHaveLength(1);
      outcomes[won[0] ? 'created' : 'archived'] += 1;
      expect(await world.orphans()).toEqual([]);
    }
    console.log(`create against archive, 20 rounds: ${JSON.stringify(outcomes)}`);
  });
});

describe('two moves', () => {
  it('of one node: one wins, the other is a version conflict', async () => {
    const child = await team();
    const [a, b] = [await department(), await department(south())];
    await rejectsWith(
      overlapped(moveTo(child, a), () => acme.move(child, 1, b)),
      'VERSION_CONFLICT',
    );
    const node = (await world.stored()).find(({ id }) => id === child);
    expect(node).toMatchObject({ parent_id: a, version: 2 });
  });

  it('of one node, started together: one wins, the other is a version conflict', async () => {
    const child = await team();
    const [a, b] = [await department(), await department(south())];
    const results = await Promise.allSettled([acme.move(child, 1, a), acme.move(child, 1, b)]);
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find(({ status }) => status === 'rejected')).toMatchObject({
      reason: { code: 'VERSION_CONFLICT' },
    });
  });

  it('that cross each other both happen, without a deadlock', async () => {
    const [a, b] = [await department(), await department(south())];
    const [x, y] = [await team(a), await team(b)];
    await expect(overlapped(moveTo(x, b), () => acme.move(y, 1, a))).resolves.toMatchObject({
      parentId: a,
    });
    const parents = new Map((await world.stored()).map((n) => [n.id, n.parent_id]));
    expect([parents.get(x), parents.get(y)]).toEqual([b, a]);
  });

  // By rank one of the two can never happen: the team goes below the department, and the
  // department asks to go below the team.
  it.each(['first', 'second'])(
    'under a node that is being moved below the mover: refused (the refused one %s)',
    async (order) => {
      const [mover, target] = [await department(), await team(south())];
      const down = moveTo(target, mover);
      if (order === 'second') {
        await rejectsWith(
          overlapped(down, () => acme.move(mover, 1, target)),
          'VALIDATION_FAILED',
          'org.parent_rank',
        );
      } else {
        // The refused transaction stays open, with the tree lock, while the other one arrives.
        const refused: Work = (tx, ctx) =>
          rejectsWith(moveTo(mover, target)(tx, ctx), 'VALIDATION_FAILED', 'org.parent_rank');
        await expect(overlapped(refused, () => acme.inTx(down))).resolves.toBeDefined();
      }
      const parents = new Map((await world.stored()).map((n) => [n.id, n.parent_id]));
      expect([parents.get(target), parents.get(mover)]).toEqual([mover, north()]);
    },
  );
});

describe('two names that differ in case only, at once', () => {
  it.each([
    ['under one parent', () => north(), 'team'],
    ['at the top', (): null => null, 'legal_entity'],
  ] as const)('are not both accepted %s', async (_, parent, type) => {
    const name = `Satış ${newId().slice(-12)}`;
    await rejectsWith(
      overlapped(
        (tx, ctx) => createNode.execute(tx, ctx, { type, parentId: parent(), name }),
        () => acme.create(type, parent(), name.replace('Satış', 'SATIŞ')),
      ),
      'VALIDATION_FAILED',
      'org.name_taken',
    );
  });
});

/** A superuser transaction that has done `statement` and not committed yet. */
async function uncommitted<T>(statement: string, values: unknown[], call: () => Promise<T>) {
  await world.superuser.query('BEGIN');
  let later: Promise<T>;
  let outcome: Promise<unknown>;
  try {
    await world.superuser.query(statement, values);
    later = call();
    outcome = Promise.allSettled([later]);
    await world.waiting();
  } finally {
    await world.superuser.query('COMMIT');
  }
  await outcome;
  return later;
}

/** What the tree lock does not reach: writers that are not commands of this package. */
describe('the order of the row locks', () => {
  // The tree lock keeps commands apart; against any other writer the lowest id is locked first.
  it('locks the lower id first, whichever of the node and the new parent it is', async () => {
    // Ids ascend with time: the node is the lower one, and the command names the parent first.
    const node = await team();
    const parent = await department();
    expect(node < parent).toBe(true);
    const lock = 'SELECT 1 FROM app.org_node WHERE id = $1 FOR UPDATE';
    await world.superuser.query('BEGIN');
    let outcome: Promise<PromiseSettledResult<unknown>[]>;
    try {
      await world.superuser.query(lock, [node]);
      outcome = Promise.allSettled([acme.move(node, 1, parent)]);
      await world.waiting();
      // The command waits for the lower row and so holds nothing of the higher one.
      await world.superuser.query(`${lock} NOWAIT`, [parent]);
    } finally {
      await world.superuser.query('ROLLBACK');
    }
    expect(await outcome).toMatchObject([{ status: 'fulfilled' }]);
  });
});

describe('a tree change that waits for another of its tenant', () => {
  it('gives up after a second, and leaves the pool to the other tenants', async () => {
    const small = await openWorld(2);
    try {
      const [busy, other] = [small.tenant('acme_demo'), small.tenant('borea_demo')];
      const before = await small.stored();
      await small.superuser.query('BEGIN');
      try {
        await small.superuser.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `organization.tree:${busy.id}`,
        ]);
        const started = performance.now();
        const waiting = Array.from({ length: 6 }, () => busy.create('team', busy.node('Saha'))).map(
          (call) => rejectsWith(call, 'VERSION_CONFLICT'),
        );
        // Behind all six in the pool's queue, and served while the lock is still held.
        const read = await other.inTx((tx, ctx) => readTree.execute(tx, ctx, {}));
        expect(read.nodes).toHaveLength(10);
        await Promise.all(waiting);
        const waited = performance.now() - started;
        // Three turns of one second on two connections.
        expect(waited).toBeGreaterThan(2_900);
        expect(waited).toBeLessThan(15_000);
      } finally {
        await small.superuser.query('ROLLBACK');
      }
      expect(await small.stored()).toEqual(before);
    } finally {
      await small.close();
    }
  });

  it('goes on once the other has committed within that second', async () => {
    const parent = await department();
    await expect(
      overlapped(createUnder(parent), () => acme.create('team', parent)),
    ).resolves.toMatchObject({ parentId: parent });
  });
});

describe('a writer beside the service', () => {
  it('that adds a member to a node: the archiving waits and is refused', async () => {
    const node = await team();
    const userId = newId();
    await world.superuser.query(
      `INSERT INTO app.app_user (id, email, display_name, status)
       VALUES ($1, $2, 'Synthetic Person', 'active')`,
      [userId, `${userId}@example.test`],
    );
    await rejectsWith(
      uncommitted(
        `INSERT INTO app.membership (tenant_id, id, user_id, type, home_node_id)
         VALUES ($1, $2, $3, 'internal', $4)`,
        [acme.id, newId(), userId, node],
        () => acme.archive(node, 1),
      ),
      'VALIDATION_FAILED',
      'org.has_active_members',
    );
  });

  it('that adds a child: the archiving waits and is refused', async () => {
    const parent = await department();
    await rejectsWith(
      uncommitted(
        `INSERT INTO app.org_node (tenant_id, id, type, name, parent_id, parent_type)
         VALUES ($1, $2, 'team', 'raw child', $3, 'department')`,
        [acme.id, newId(), parent],
        () => acme.archive(parent, 1),
      ),
      'VALIDATION_FAILED',
      'org.has_active_children',
    );
    expect(await world.orphans()).toEqual([]);
  });

  it('that takes the name: the constraint is said as the service says it', async () => {
    const parent = await department();
    await rejectsWith(
      uncommitted(
        `INSERT INTO app.org_node (tenant_id, id, type, name, parent_id, parent_type)
         VALUES ($1, $2, 'team', 'Taken', $3, 'department')`,
        [acme.id, newId(), parent],
        () => acme.create('team', parent, 'Taken'),
      ),
      'VALIDATION_FAILED',
      'org.name_taken',
    );
  });

  it('that deadlocks with a command: a version conflict, and nothing is retried', async () => {
    const [parent, child] = [await department(), await team()];
    await world.superuser.query('BEGIN');
    let outcome: Promise<PromiseSettledResult<unknown>[]>;
    try {
      await world.superuser.query('SELECT 1 FROM app.org_node WHERE id = $1 FOR UPDATE', [parent]);
      // Holds the tree lock and waits for the parent row.
      outcome = Promise.allSettled([acme.move(child, 1, parent)]);
      await world.waiting();
      // Closes the circle. The command has waited longer, so it is the one that is ended.
      await world.superuser.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `organization.tree:${acme.id}`,
      ]);
    } finally {
      await world.superuser.query('ROLLBACK');
    }
    expect(await outcome).toMatchObject([
      { status: 'rejected', reason: { code: 'VERSION_CONFLICT' } },
    ]);
    expect((await world.stored()).find(({ id }) => id === child)).toMatchObject({ version: 1 });
  });
});

/**
 * What authorization relies on holds for any statement of the application, without the service:
 * no active node below an archived one, and no active member at home on one.
 */
describe('the database, without the service', () => {
  const PARENT_KEY = 'org_node_parent_active_fkey';
  const HOME_KEY = 'membership_home_node_active_fkey';

  const raw = (statement: (tx: TenantTx) => Promise<unknown>) => acme.inTx(statement);
  const setStatus = (id: string, status: string) =>
    raw((tx) => sql`UPDATE app.org_node SET status = ${status} WHERE id = ${id}`.execute(tx));
  const insertTeam = (parentId: string) =>
    raw((tx) =>
      sql`INSERT INTO app.org_node (tenant_id, id, type, name, parent_id, parent_type)
          VALUES (${acme.id}, ${newId()}, 'team', ${newId()}, ${parentId}, 'department')`.execute(
        tx,
      ),
    );
  const archived = async () => {
    const id = await department();
    await acme.archive(id, 1);
    return id;
  };
  async function newUser(): Promise<string> {
    const userId = newId();
    await world.superuser.query(
      `INSERT INTO app.app_user (id, email, display_name, status)
       VALUES ($1, $2, 'Synthetic Person', 'active')`,
      [userId, `${userId}@example.test`],
    );
    return userId;
  }
  const addMember = async (homeNodeId: string | null, status = 'active', person?: string) => {
    const [id, userId] = [newId(), person ?? (await newUser())];
    await raw((tx) =>
      sql`INSERT INTO app.membership (tenant_id, id, user_id, type, status, home_node_id)
          VALUES (${acme.id}, ${id}, ${userId}, 'internal', ${status}, ${homeNodeId})`.execute(tx),
    );
    return id;
  };
  const refusedBy = (call: Promise<unknown>, constraint: string) =>
    expect(call).rejects.toMatchObject({ code: '23503', constraint });

  it('refuses an active node moved or added under an archived parent', async () => {
    const [parent, child] = [await archived(), await team()];
    await refusedBy(
      raw((tx) =>
        sql`UPDATE app.org_node SET parent_id = ${parent}, parent_type = 'department'
            WHERE id = ${child}`.execute(tx),
      ),
      PARENT_KEY,
    );
    await refusedBy(insertTeam(parent), PARENT_KEY);
    expect(await world.orphans()).toEqual([]);
  });

  it('refuses to archive a node with active children', async () => {
    const parent = await department();
    await insertTeam(parent);
    await refusedBy(setStatus(parent, 'archived'), PARENT_KEY);
    expect(await world.orphans()).toEqual([]);
  });

  it('refuses to make a node active again below an archived parent', async () => {
    const parent = await department();
    const child = await team(parent);
    await acme.archive(child, 1);
    // An archived child is no obstacle, and stays where it is.
    await acme.archive(parent, 1);
    await refusedBy(setStatus(child, 'active'), PARENT_KEY);
    expect(await world.orphans()).toEqual([]);
  });

  it('refuses a child that was added while its parent was being archived', async () => {
    const parent = await department();
    await refusedBy(
      uncommitted(`UPDATE app.org_node SET status = 'archived' WHERE id = $1`, [parent], () =>
        insertTeam(parent),
      ),
      PARENT_KEY,
    );
    expect(await world.orphans()).toEqual([]);
  });

  it('refuses an active member at home on an archived node, however it comes about', async () => {
    const node = await archived();
    await refusedBy(addMember(node), HOME_KEY);
    const sleeping = await addMember(node, 'inactive');
    await refusedBy(
      raw((tx) =>
        sql`UPDATE app.membership SET status = 'active' WHERE id = ${sleeping}`.execute(tx),
      ),
      HOME_KEY,
    );
    const busy = await team();
    await addMember(busy);
    await refusedBy(setStatus(busy, 'archived'), HOME_KEY);
  });

  it('refuses a member who was added while the home node was being archived', async () => {
    // The person first: the superuser's transaction below would hide one that it made itself.
    const [node, person] = [await team(), await newUser()];
    await refusedBy(
      uncommitted(`UPDATE app.org_node SET status = 'archived' WHERE id = $1`, [node], () =>
        addMember(node, 'active', person),
      ),
      HOME_KEY,
    );
  });

  it('takes a member without a home node', async () => {
    await expect(addMember(null)).resolves.toBeDefined();
  });
});
