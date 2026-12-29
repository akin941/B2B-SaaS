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
   * It rejects with the error of `fn`, and with:
   * - `TenantContextError`: `ctx` was not issued for this `Db`; no connection is taken;
   * - `NestedTenantTxError`: a transaction of this or another `Db` is already open here;
   * - `TenantTxClosedError`: a query was still running when `fn` resolved;
   * - `TenantTxAbortedError`: `fn` hid a failed statement, a statement was cancelled (most
   *   often by a time limit), or the connection was closed, as it is when `fn` runs no statement or
   *   the transaction stays open for too long, or it did not answer; `cause` is what the driver said;
   * - `TenantTxOutcomeUnknownError`: the connection was lost, or did not answer, during the COMMIT:
   *   nobody knows whether it was committed. Run the work again only if it is idempotent;
   * - `TenantTxRefusedError`: a statement or a use of `tx` that is not allowed, from `fn`;
   * - `DbCheckError` (`@aibos/db/bootstrap`): no connection within 10 seconds, or one that did not
   *   answer before the transaction was open; a failed check of the role, a transaction that the database opened for another tenant, or a closed `Db`. A module lets it propagate; only the composition root handles it;
   * - the driver's own error, with its SQLSTATE in `code`, when the server fails a statement or the
   *   COMMIT.
   * Nothing is committed in any of these cases but that of the unknown outcome.
   */
  withTenantTx<T>(ctx: TenantContext, fn: (tx: TenantTx) => Promise<T>): Promise<T>;
  /**
   * Readiness: a connection whose role check is current answers one fixed statement. No tenant, no
   * input, no data. Rejects with `DbCheckError` when there is no such connection or it does not
   * answer in time (also after `close()`), and inside an open transaction of any `Db` with
   * `TenantTxRefusedError`.
   */
  ping(): Promise<void>;
  /**
   * Takes no new transaction, and resolves when the running ones are done. Inside one of them it
   * rejects with `TenantTxRefusedError`.
   */
  close(): Promise<void>;
}
