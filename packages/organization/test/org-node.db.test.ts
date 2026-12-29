/** The shape rules of `app.org_node` and of `membership.home_node_id`, held by the database itself. */
import { newId } from '@aibos/contracts';
import { createScratchDatabase, repositoryRoot, type ScratchDb } from '@aibos/db/test-support';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OrgNodeType } from '../src/index.ts';

type Client = Awaited<ReturnType<ScratchDb['connect']>>;

const TYPES = ['legal_entity', 'branch', 'department', 'team'] as const;
/** Child type to the parent types it may have; `null` is "no parent". */
const ALLOWED: Record<OrgNodeType, readonly (OrgNodeType | null)[]> = {
  legal_entity: [null],
  branch: ['legal_entity'],
  department: ['legal_entity', 'branch'],
  team: ['legal_entity', 'branch', 'department'],
};
const roots = ['platform', 'organization', 'identity'].map((name) =>
  resolve(repositoryRoot, `packages/${name}/migrations`),
);

interface Node {
  id: string;
  type: OrgNodeType;
}

/** A scratch database with two tenants, A and B, each with one node of every type in a chain. */
async function world() {
  const scratch = await createScratchDatabase({ migrationRoots: roots });
  const clients: Client[] = [];
  const connect = async (role: Parameters<ScratchDb['connect']>[0]) => {
    const client = await scratch.connect(role);
    clients.push(client);
    return client;
  };
  const runtime = await connect('app_runtime');
  const auth = await connect('app_auth');
  const owner = await connect('app_owner');
  const [a, b] = [newId(), newId()];

  /** One transaction of a tenant, as the application role; always rolled back unless `keep`. */
  async function inTenant<T>(tenant: string, work: () => Promise<T>, keep = false): Promise<T> {
    await runtime.query('BEGIN');
    try {
      await runtime.query('SELECT app.open_tenant_transaction($1, $2)', [tenant, 'test']);
      const result = await work();
      await runtime.query(keep ? 'COMMIT' : 'ROLLBACK');
      return result;
    } catch (error) {
      await runtime.query('ROLLBACK');
      throw error;
    }
  }
  const insert = (
    client: Client,
    tenant: string,
    values: {
      id?: string;
      type: string;
      name?: string;
      parentId?: string | null;
      parentType?: string | null;
      taxNumber?: string;
      country?: string;
    },
  ) => {
    const id = values.id ?? newId();
    return client.query(
      `INSERT INTO app.org_node
         (tenant_id, id, type, name, parent_id, parent_type, tax_number, country)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        tenant,
        id,
        values.type,
        values.name ?? `node ${id}`,
        values.parentId ?? null,
        values.parentType ?? null,
        values.taxNumber ?? null,
        values.country ?? null,
      ],
    );
  };

  const chain: Record<string, Record<OrgNodeType, Node>> = {};
  for (const tenant of [a, b]) {
    const nodes = Object.fromEntries(TYPES.map((type) => [type, { id: newId(), type }])) as Record<
      OrgNodeType,
      Node
    >;
    await inTenant(
      tenant,
      async () => {
        await runtime.query(
          `INSERT INTO app.tenant (id, slug, name, locale, base_currency)
           VALUES ($1, $2, 'Demo', 'en', 'EUR')`,
          [tenant, `t-${tenant}`],
        );
        let parent: Node | undefined;
        for (const type of TYPES) {
          await insert(runtime, tenant, {
            ...nodes[type],
            parentId: parent?.id ?? null,
            parentType: parent?.type ?? null,
          });
          parent = nodes[type];
        }
      },
      true,
    );
    chain[tenant] = nodes;
  }
  const nodesOf = (tenant: string) => chain[tenant] as Record<OrgNodeType, Node>;

  return {
    ...{ scratch, runtime, auth, owner, a, b, inTenant, insert, nodesOf, connect },
    dispose: async () => {
      await Promise.all(clients.map((client) => client.end()));
      await scratch.drop();
    },
  };
}

type World = Awaited<ReturnType<typeof world>>;

/** `ok`, or how the database refused: SQLSTATE and the constraint. */
async function outcome(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return 'ok';
  } catch (error) {
    const { code, constraint } = error as { code?: string; constraint?: string };
    return constraint ? `${String(code)} ${constraint}` : String(code);
  }
}

describe('the shape of the tree, as the application role inserts', () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  });
  afterAll(async () => {
    await w.dispose();
  });

  /** A node of `type` under the node of `parent` in A, or under none. */
  const add = (type: OrgNodeType, parent: OrgNodeType | null) => {
    const above = parent && w.nodesOf(w.a)[parent];
    return outcome(
      w.inTenant(w.a, () =>
        w.insert(w.runtime, w.a, {
          type,
          parentId: above ? above.id : null,
          parentType: above ? above.type : null,
        }),
      ),
    );
  };

  it('accepts exactly the allowed parent types: the whole matrix', async () => {
    const rows: string[] = [];
    for (const type of TYPES) {
      const cells: string[] = [];
      for (const parent of [null, ...TYPES]) {
        const result = await add(type, parent);
        const allowed = ALLOWED[type].includes(parent);
        expect(result === 'ok', `${type} under ${String(parent)}: ${result}`).toBe(allowed);
        if (!allowed) expect(result).toMatch(/^23514 org_node_(root|rank)_check$/);
        cells.push(`${parent ?? 'none'}=${result === 'ok' ? 'yes' : 'no'}`);
      }
      rows.push(`${type}: ${cells.join(' ')}`);
    }
    console.log(['child: parent=accepted', ...rows].join('\n'));
  });

  it('refuses a claim about the type of the parent that is not so', async () => {
    const { team } = w.nodesOf(w.a);
    const claim = w.inTenant(w.a, () =>
      w.insert(w.runtime, w.a, { type: 'branch', parentId: team.id, parentType: 'legal_entity' }),
    );
    expect(await outcome(claim)).toBe('23503 org_node_parent_fkey');
  });

  // A foreign key with one column NULL is not checked at all.
  it.each([
    ['a parent without its type', true, false],
    ['a type without its parent', false, true],
  ])('refuses %s', async (_, withId, withType) => {
    const { legal_entity: entity } = w.nodesOf(w.a);
    const half = w.inTenant(w.a, () =>
      w.insert(w.runtime, w.a, {
        type: 'team',
        parentId: withId ? newId() : null,
        parentType: withType ? entity.type : null,
      }),
    );
    expect(await outcome(half)).toMatch(/^23514 org_node_(parent_pair|root)_check$/);
  });

  // Without a parent a legal entity is where the root rule wants it: only the pair is half there.
  // The rank rule refuses it too; the pair rule is the one PostgreSQL checks first.
  it('refuses a legal entity with the type of a parent and no parent', async () => {
    const half = w.inTenant(w.a, () =>
      w.insert(w.runtime, w.a, { type: 'legal_entity', parentType: 'branch' }),
    );
    expect(await outcome(half)).toBe('23514 org_node_parent_pair_check');
  });

  it('refuses a node that is its own parent', async () => {
    const id = newId();
    const self = w.inTenant(w.a, () =>
      w.insert(w.runtime, w.a, { id, type: 'branch', parentId: id, parentType: 'branch' }),
    );
    expect(await outcome(self)).toBe('23514 org_node_rank_check');
  });

  it('refuses a type that does not exist, as child and as parent type', async () => {
    const child = w.inTenant(w.a, () => w.insert(w.runtime, w.a, { type: 'division' }));
    expect(await outcome(child)).toMatch(/^23514 /);
    const { branch } = w.nodesOf(w.a);
    const parent = w.inTenant(w.a, () =>
      w.insert(w.runtime, w.a, { type: 'team', parentId: branch.id, parentType: 'division' }),
    );
    expect(await outcome(parent)).toBe('23514 org_node_rank_check');
  });

  it('accepts the parent of the own tenant and refuses the real one of another', async () => {
    const under = (tenant: string) => {
      const parent = w.nodesOf(tenant).branch;
      return outcome(
        w.inTenant(w.a, () =>
          w.insert(w.runtime, w.a, { type: 'team', parentId: parent.id, parentType: parent.type }),
        ),
      );
    };
    expect(await under(w.a)).toBe('ok');
    expect(await under(w.b)).toBe('23503 org_node_parent_fkey');
  });

  it('keeps a tax number and a country to legal entities', async () => {
    const { legal_entity: entity } = w.nodesOf(w.a);
    const extra = { taxNumber: 'INVALID-TAX', country: 'TR' };
    const root = w.inTenant(w.a, () =>
      w.insert(w.runtime, w.a, { type: 'legal_entity', ...extra }),
    );
    expect(await outcome(root)).toBe('ok');
    for (const one of [{ taxNumber: 'INVALID-TAX' }, { country: 'TR' }]) {
      const branch = w.inTenant(w.a, () =>
        w.insert(w.runtime, w.a, {
          type: 'branch',
          parentId: entity.id,
          parentType: entity.type,
          ...one,
        }),
      );
      expect(await outcome(branch)).toBe('23514 org_node_legal_entity_check');
    }
  });

  it('refuses two siblings of one name, roots included, and nothing else', async () => {
    const { legal_entity: entity, branch } = w.nodesOf(w.a);
    const two = (first: Node | null, second: Node | null) => {
      const one = (parent: Node | null) =>
        w.insert(w.runtime, w.a, {
          type: parent ? 'team' : 'legal_entity',
          name: 'Same',
          parentId: parent?.id ?? null,
          parentType: parent?.type ?? null,
        });
      return outcome(
        w.inTenant(w.a, async () => {
          await one(first);
          await one(second);
        }),
      );
    };
    expect(await two(branch, branch)).toBe('23505 org_node_sibling_name_key');
    expect(await two(null, null)).toBe('23505 org_node_sibling_name_key');
    expect(await two(entity, branch)).toBe('ok');
    // An archived node keeps its name, and another may take it.
    const reused = w.inTenant(w.a, async () => {
      const add = () => w.insert(w.runtime, w.a, { type: 'legal_entity', name: 'Reused' });
      await add();
      await w.runtime.query(`UPDATE app.org_node SET status = 'archived' WHERE name = 'Reused'`);
      await add();
    });
    expect(await outcome(reused)).toBe('ok');
    // Another tenant may use a name this one uses.
    for (const tenant of [w.a, w.b]) {
      const named = w.inTenant(
        tenant,
        () => w.insert(w.runtime, tenant, { type: 'legal_entity', name: 'Shared' }),
        true,
      );
      expect(await outcome(named)).toBe('ok');
    }
  });

  const named = (name: string) =>
    outcome(w.inTenant(w.a, () => w.insert(w.runtime, w.a, { type: 'legal_entity', name })));

  it.each([
    ['nothing', ''],
    ['spaces alone', '   '],
    ['a leading space', ' Satış'],
    ['a trailing space', 'Satış '],
    ['a trailing tab', 'Satış\t'],
    ['a leading line break', '\nSatış'],
    ['a trailing no-break space', 'Satış\u00A0'],
    ['a leading ideographic space', '\u3000Satış'],
    ['201 characters', 'ş'.repeat(201)],
    ['a megabyte', 'a'.repeat(1_000_000)],
    ['a decomposed letter', 'Satı' + 's\u0327'],
  ])('refuses a name of %s', async (_, name) => {
    expect(await named(name)).toBe('23514 org_node_name_check');
  });

  it.each(['Şube İzmir Iğdır ısı ÇÖĞÜ', 'A B', 'ş'.repeat(200), 'x'])(
    'accepts the name %j',
    async (name) => {
      expect(await named(name)).toBe('ok');
    },
  );

  it('shows a tenant its own nodes and nothing without a context', async () => {
    const count =
      'SELECT count(*)::int AS n, count(DISTINCT tenant_id)::int AS t FROM app.org_node';
    const own = await w.inTenant(
      w.a,
      async () => (await w.runtime.query<{ n: number; t: number }>(count)).rows[0],
    );
    expect(own).toMatchObject({ t: 1 });
    expect((await w.runtime.query(count)).rows[0]).toEqual({ n: 0, t: 0 });
  });
});

describe('what the application roles may do with a node today', () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  });
  afterAll(async () => {
    await w.dispose();
  });

  const change = (sql: string) =>
    outcome(
      w.inTenant(w.a, async () => {
        const { rowCount } = await w.runtime.query(sql, [w.nodesOf(w.a).team.id]);
        expect(rowCount).toBe(1);
      }),
    );

  it.each([
    `UPDATE app.org_node SET name = 'Renamed' WHERE id = $1`,
    `UPDATE app.org_node SET status = 'archived', version = version + 1, updated_at = now()
     WHERE id = $1`,
    // Moving a node, for the tree service.
    `UPDATE app.org_node SET parent_id = parent_id, parent_type = parent_type WHERE id = $1`,
  ])('app_runtime may: %s', async (sql) => {
    expect(await change(sql)).toBe('ok');
  });

  it.each([
    `UPDATE app.org_node SET type = type WHERE id = $1`,
    `UPDATE app.org_node SET tenant_id = tenant_id WHERE id = $1`,
    `UPDATE app.org_node SET id = id WHERE id = $1`,
    `UPDATE app.org_node SET tax_number = NULL WHERE id = $1`,
    `DELETE FROM app.org_node WHERE id = $1`,
  ])('app_runtime may not: %s', async (sql) => {
    expect(await change(sql)).toBe('42501');
  });

  it('app_auth has nothing on the table', async () => {
    expect(await outcome(w.auth.query('SELECT id FROM app.org_node'))).toBe('42501');
  });
});

/**
 * Moving is granted to the tree service and changing a type to nobody. What must hold are the
 * constraints, so the statements run as the owner here. Row-level security is not forced in this
 * scratch database, or the owner would see no row and every statement would change none.
 */
describe('moving a node and changing its type, once somebody may', () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
    await w.owner.query('ALTER TABLE app.org_node NO FORCE ROW LEVEL SECURITY');
  });
  afterAll(async () => {
    await w.dispose();
  });

  const MOVE = `UPDATE app.org_node SET type = $3, parent_id = $4, parent_type = $5
                WHERE tenant_id = $1 AND id = $2`;

  /** A new node of A under `parent`, committed. */
  async function fresh(type: OrgNodeType, parent: Node): Promise<Node> {
    const id = newId();
    await w.insert(w.owner, w.a, { id, type, parentId: parent.id, parentType: parent.type });
    return { id, type };
  }

  /** Every node reaches a root, and every parent has a lower rank than its child. */
  async function assertTree(): Promise<void> {
    const { rows } = await w.owner.query<{
      id: string;
      type: OrgNodeType;
      parent_id: string | null;
    }>('SELECT id, type, parent_id FROM app.org_node');
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const row of rows) {
      let node = row;
      while (node.parent_id !== null) {
        const parent = byId.get(node.parent_id);
        if (!parent) throw new Error('a parent is missing');
        expect(TYPES.indexOf(parent.type)).toBeLessThan(TYPES.indexOf(node.type));
        node = parent;
      }
      expect(node.type).toBe('legal_entity');
    }
  }

  it('moves a node where the order allows it: the control', async () => {
    const { legal_entity: entity, team } = w.nodesOf(w.a);
    const moved = await w.owner.query(MOVE, [w.a, team.id, 'team', entity.id, entity.type]);
    expect(moved.rowCount).toBe(1);
    await assertTree();
  });

  it('refuses a node as its own parent', async () => {
    const { branch } = w.nodesOf(w.a);
    const self = w.owner.query(MOVE, [w.a, branch.id, 'branch', branch.id, 'branch']);
    expect(await outcome(self)).toBe('23514 org_node_rank_check');
  });

  it('refuses a two-node cycle', async () => {
    const { legal_entity: entity } = w.nodesOf(w.a);
    const branch = await fresh('branch', entity);
    const below = await fresh('department', branch);
    // The branch under its own child. As a branch it breaks the order; as a team, which would be in
    // order, the child still refers to it as a branch.
    const truthful = w.owner.query(MOVE, [w.a, branch.id, 'branch', below.id, 'department']);
    expect(await outcome(truthful)).toBe('23514 org_node_rank_check');
    const forged = w.owner.query(MOVE, [w.a, branch.id, 'team', below.id, 'department']);
    expect(await outcome(forged)).toBe('23503 org_node_parent_fkey');
    await assertTree();
  });

  it('refuses another type for a node with children, and allows it for one without', async () => {
    const { legal_entity: entity } = w.nodesOf(w.a);
    const parent = await fresh('branch', entity);
    const leaf = await fresh('team', parent);
    const change = (node: Node, type: OrgNodeType) =>
      w.owner.query(MOVE, [w.a, node.id, type, entity.id, entity.type]);
    expect(await outcome(change(parent, 'department'))).toBe('23503 org_node_parent_fkey');
    expect(await outcome(change(leaf, 'department'))).toBe('ok');
    await assertTree();
  });

  // Two departments: each may become a team under the other, but not both.
  it('lets at most one of two concurrent moves commit that would make a cycle', async () => {
    const { legal_entity: entity } = w.nodesOf(w.a);
    const [first, second] = [await fresh('department', entity), await fresh('department', entity)];
    const other = await w.connect('app_owner');
    const move = (client: Client, node: Node, under: Node) =>
      client.query(MOVE, [w.a, node.id, 'team', under.id, 'department']);
    await w.owner.query('BEGIN');
    await other.query('BEGIN');
    const { rows } = await other.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    expect((await move(w.owner, first, second)).rowCount).toBe(1);
    const late = outcome(move(other, second, first));
    // It has to wait for the first, or the two did not overlap at all.
    const superuser = await w.connect('superuser');
    await expect
      .poll(async () => {
        const { rows: seen } = await superuser.query<{ wait_event_type: string | null }>(
          `SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1`,
          [rows[0]?.pid],
        );
        return seen[0]?.wait_event_type;
      })
      .toBe('Lock');
    await w.owner.query('COMMIT');
    expect(await late).toBe('23503 org_node_parent_fkey');
    await other.query('ROLLBACK');
    const after = await w.owner.query<{ type: string }>(
      'SELECT type FROM app.org_node WHERE id = ANY($1)',
      [[first.id, second.id]],
    );
    expect(after.rows.map(({ type }) => type).sort()).toEqual(['department', 'team']);
    await assertTree();
  });
});

describe('membership.home_node_id', () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  });
  afterAll(async () => {
    await w.dispose();
  });

  /** A member of A whose home is `home`. */
  async function member(home: string | null) {
    const user = newId();
    await w.auth.query('INSERT INTO app.app_user (id, email, display_name) VALUES ($1, $2, $3)', [
      user,
      `${user}@example.test`,
      'Someone',
    ]);
    return outcome(
      w.inTenant(w.a, () =>
        w.runtime.query(
          `INSERT INTO app.membership (tenant_id, id, user_id, type, home_node_id)
           VALUES ($1, $2, $3, 'internal', $4)`,
          [w.a, newId(), user, home],
        ),
      ),
    );
  }

  it('takes a node of the own tenant or none, and no node of another', async () => {
    expect(await member(w.nodesOf(w.a).team.id)).toBe('ok');
    expect(await member(null)).toBe('ok');
    expect(await member(w.nodesOf(w.b).team.id)).toBe('23503 membership_home_node_fkey');
  });

  it('cannot be changed by app_runtime yet', async () => {
    const update = w.inTenant(w.a, () =>
      w.runtime.query('UPDATE app.membership SET home_node_id = NULL'),
    );
    expect(await outcome(update)).toBe('42501');
  });

  it('is not read by app_auth, which reads the columns the look-up needs', async () => {
    const read = (columns: string) =>
      outcome(w.auth.query(`SELECT ${columns} FROM app.membership`));
    expect(await read('id, tenant_id, user_id, type, status')).toBe('ok');
    for (const column of ['home_node_id', 'version', 'created_at', '*']) {
      expect(await read(column), column).toBe('42501');
    }
  });
});
