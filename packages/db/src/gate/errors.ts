/** What `withTenantTx` and its handle throw. No message carries a value of the caller. */

/** No tenant context, or not one that `issueTenantContext` made for this `Db`. */
export class TenantContextError extends Error {
  override readonly name = 'TenantContextError';
}

/** `withTenantTx` inside an open one, of the same `Db` or another. Pass the `tx` on instead. */
export class NestedTenantTxError extends Error {
  override readonly name = 'NestedTenantTxError';

  constructor() {
    super('withTenantTx was called inside an open tenant transaction: pass the tx as a parameter');
  }
}

/** The transaction is over: the query was not run, or what it did was rolled back. */
export class TenantTxClosedError extends Error {
  override readonly name = 'TenantTxClosedError';
}

/**
 * Nothing was committed: a statement failed and the callback hid it, a statement ran for too long, or
 * the callback did nothing for too long. `cause` is what the driver said.
 */
export class TenantTxAbortedError extends Error {
  override readonly name = 'TenantTxAbortedError';
}

/** A statement or a use of the handle that a tenant transaction does not allow. */
export class TenantTxRefusedError extends Error {
  override readonly name = 'TenantTxRefusedError';
}
