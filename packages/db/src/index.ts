// What every package sees of the database: a gate it is given, never a way to make one.
export type { Db } from './gate/contract.ts';
export {
  NestedTenantTxError,
  TenantContextError,
  TenantTxAbortedError,
  TenantTxClosedError,
  TenantTxOutcomeUnknownError,
  TenantTxRefusedError,
} from './gate/errors.ts';
export { isOpenedWith, type TenantTx } from './gate/transaction.ts';
