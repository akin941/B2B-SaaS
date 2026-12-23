/**
 * Two changes at once. The overlap is real and ordered: one transaction is held open with its change
 * done until the other one is seen waiting for a lock.
 */
import { newId, type TenantContext } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { archiveNode, createNode, moveNode } from '../src/index.ts';
import { openWorld, rejectsWith, type World } from './world.ts';

let world: World;
let acme: ReturnType<World['tenant']>;

beforeAll(async () => {
  world = await openWorld();
  acme = world.tenant('acme_demo');
});

afterAll(async () => {
  await world.close();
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

  it.each([true, false])(
    'under a node that is being moved below the mover: refused (lower first: %s)',
    async (lowerFirst) => {
      const [mover, target] = [await department(), await team(south())];
      // The team goes below the department while the department asks to go below the team.
      const down = moveTo(target, mover);
      if (lowerFirst) {
        await rejectsWith(
          overlapped(down, () => acme.move(mover, 1, target)),
          'VALIDATION_FAILED',
          'org.parent_rank',
        );
      } else {
        const up = () => acme.move(mover, 1, target);
        await rejectsWith(up(), 'VALIDATION_FAILED', 'org.parent_rank');
        await expect(acme.inTx(down)).resolves.toBeDefined();
      }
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

/** What the tree lock does not reach: writers that are not commands of this package. */
describe('a writer beside the service', () => {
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
