/** What the holder of a database can do with it. */
import type { TenantContext } from '@aibos/contracts';
import type { TenantTx } from './transaction.ts';

export interface Db {
  /**
   * Runs `fn` in one transaction of the tenant of `ctx`. Its result is returned only after the
   * COMMIT; if it rejects, everything is rolled back and that very error is thrown.
   *
   * `tx` ends with the call. Await every query, and give `tx` to the services that `fn` calls:
   * a second `withTenantTx` inside it is an error, also for the same tenant.
   *
   * @throws TenantContextError `ctx` was not issued for this `Db`; no connection is taken
   * @throws NestedTenantTxError
   * @throws TenantTxClosedError a query was still running when `fn` resolved; it is rolled back
   * @throws TenantTxAbortedError `fn` hid a failed statement; everything is rolled back
   */
  withTenantTx<T>(ctx: TenantContext, fn: (tx: TenantTx) => Promise<T>): Promise<T>;
  /** Takes no new transaction, and resolves when the running ones are done. */
  close(): Promise<void>;
}
