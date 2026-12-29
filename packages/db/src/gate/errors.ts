/** What `withTenantTx` and its handle throw. No message carries a value of the caller. */

/**
 * No tenant context, or not one that `issueTenantContext` made for this `Db`; or no user id for a
 * transaction of the pre-login role.
 */
export class TenantContextError extends Error {
  override readonly name = 'TenantContextError';
}

/** A transaction inside an open one, of the same `Db` or another, of either kind. Pass the `tx` on instead. */
export class NestedTenantTxError extends Error {
  override readonly name = 'NestedTenantTxError';

  constructor() {
    super('A transaction was asked for inside an open one: pass the tx as a parameter');
  }
}

/** The transaction is over: the query was not run, or what it did was rolled back. */
export class TenantTxClosedError extends Error {
  override readonly name = 'TenantTxClosedError';
}

/**
 * Nothing was committed: a statement failed and the callback hid it, a statement was cancelled, or
 * the connection was closed, by a time limit or otherwise. `cause` is what the driver said.
 */
export class TenantTxAbortedError extends Error {
  override readonly name = 'TenantTxAbortedError';
}

/**
 * The connection was lost, or did not answer in time, after the COMMIT was sent: the transaction
 * may or may not have been committed, and the gate cannot tell. No `TenantTxAbortedError`, which
 * means that nothing was committed. Run the work again only if it is idempotent; else look first
 * whether it was done. `cause` is what the driver said.
 */
export class TenantTxOutcomeUnknownError extends Error {
  override readonly name = 'TenantTxOutcomeUnknownError';
}

/** A statement or a use of the handle that a tenant transaction does not allow. */
export class TenantTxRefusedError extends Error {
  override readonly name = 'TenantTxRefusedError';
}
