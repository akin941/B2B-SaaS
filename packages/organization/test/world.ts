/**
 * A copy of the seeded database of its own, with the application's gate and the superuser beside it
 * for what the application cannot do.
 */
import { Secret } from '@aibos/config';
import { newId, TenantId, type AppError, type TenantContext } from '@aibos/contracts';
import type { Db, TenantTx } from '@aibos/db';
import { createDb, issueTenantContext } from '@aibos/db/bootstrap';
import { createScratchDatabase, localConnection } from '@aibos/db/test-support';
import { buildTwoTenantFixture } from '@aibos/testing';
import { expect } from 'vitest';
import {
  archiveNode,
  createNode,
  moveNode,
  renameNode,
  type NodeView,
  type OrgNodeType,
} from '../src/index.ts';

export async function openWorld() {
  const template = process.env['AIBOS_SEEDED_TEMPLATE'];
  if (template === undefined) throw new Error('No seeded template: run with the global setup');
  const scratch = await createScratchDatabase({ template: { name: template } });
  const target = { role: 'app_runtime', database: scratch.name, via: 'pooler' } as const;
  const { host = '', port = 0, user = '', password } = localConnection(target);
  const secret = new Secret(password as string);
  const db: Db = await createDb({
    ...{ host, port, user, database: scratch.name, password: secret, poolSize: 4 },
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

  /** Until this many statements of this database wait for a lock. */
  const waiting = async (count = 1): Promise<void> => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const { rows } = await superuser.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = $1 AND wait_event_type = 'Lock'`,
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

export type World = Awaited<ReturnType<typeof openWorld>>;

/** An `AppError` with this code, and for a refused rule this reason. */
export async function rejectsWith(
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
