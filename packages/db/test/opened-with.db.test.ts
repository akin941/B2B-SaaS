/** `isOpenedWith`: whether a handle's transaction was opened with exactly this context. */
import { Secret } from '@aibos/config';
import { newId, type TenantContext } from '@aibos/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthDb, createDb, issueTenantContext } from '../src/bootstrap/index.ts';
import { isOpenedWith, type Db, type TenantTx } from '../src/index.ts';
import {
  createScratchDatabase,
  localConnection,
  type ScratchDb,
} from '../src/test-support/index.ts';

let scratch: ScratchDb;
let db: Db;

beforeAll(async () => {
  scratch = await createScratchDatabase();
  const target = { role: 'app_runtime', database: scratch.name, via: 'pooler' } as const;
  const { host = '', port = 0, user = '', password } = localConnection(target);
  const secret = new Secret(password as string);
  db = await createDb({ host, port, user, database: scratch.name, password: secret });
});

afterAll(async () => {
  await db.close();
  await scratch.drop();
});

const context = (tenantId: string = newId()): TenantContext =>
  issueTenantContext(db, { tenantId, actor: { type: 'system', name: 'test' }, requestId: newId() });

describe('isOpenedWith', () => {
  it('knows the context of the transaction, through every handle made of it', async () => {
    const ctx = context();
    await db.withTenantTx(ctx, (tx) => {
      const handles = [
        tx,
        tx.$extendTables<{ 'app.thing': { id: string } }>(),
        tx.withSchema('app'),
        tx.withoutPlugins(),
      ];
      for (const handle of handles) {
        expect(isOpenedWith(handle as TenantTx, ctx)).toBe(true);
      }
      return Promise.resolve();
    });
  });

  it('knows no copy, no other context and no other transaction', async () => {
    const ctx = context();
    const same = context(ctx.tenantId);
    await db.withTenantTx(ctx, (tx) => {
      expect(isOpenedWith(tx, { ...ctx })).toBe(false);
      expect(isOpenedWith(tx, same)).toBe(false);
      expect(isOpenedWith(tx, undefined as never)).toBe(false);
      return Promise.resolve();
    });
    // The same context opens a second transaction; the handle of the first stays closed.
    const first = await db.withTenantTx(ctx, (tx) => Promise.resolve(tx));
    await db.withTenantTx(ctx, (tx) => {
      expect(isOpenedWith(tx, ctx)).toBe(true);
      expect(isOpenedWith(first, ctx)).toBe(false);
      return Promise.resolve();
    });
  });

  it('knows no context for a transaction before a tenant is chosen', async () => {
    const target = { role: 'app_auth', database: scratch.name, via: 'pooler' } as const;
    const { host = '', port = 0, user = '', password } = localConnection(target);
    const secret = new Secret(password as string);
    const auth = await createAuthDb({ host, port, user, database: scratch.name, password: secret });
    try {
      await auth.withAuthTx((tx) => {
        // A handle that no tenant context was registered for.
        const handle = tx as unknown as TenantTx;
        expect(isOpenedWith(handle, undefined as never)).toBe(false);
        expect(isOpenedWith(handle, context())).toBe(false);
        return Promise.resolve();
      });
    } finally {
      await auth.close();
    }
  });
});
