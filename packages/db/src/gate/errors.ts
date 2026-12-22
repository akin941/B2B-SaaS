/** What `withTenantTx` and its handle throw. No message carries a value of the caller. */

/** No tenant context, or not one that `issueTenantContext` made for this `Db`. */
export class TenantContextError extends Error {
  override readonly name = 'TenantContextError';
}

/** `withTenantTx` inside an open `withTenantTx`. Pass the `tx` on instead. */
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

/** A statement failed and the callback hid it. Nothing was committed; `cause` is the failure. */
export class TenantTxAbortedError extends Error {
  override readonly name = 'TenantTxAbortedError';
}

/** A statement or a use of the handle that a tenant transaction does not allow. */
export class TenantTxRefusedError extends Error {
  override readonly name = 'TenantTxRefusedError';
}
