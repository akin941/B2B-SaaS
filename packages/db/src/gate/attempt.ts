/** The limits of the gate added up, for whoever has to wait longer than one call can take. */
import { CHECK_MESSAGES } from './checks.ts';
import { CHECK_TIMEOUT_MS, TIMEOUT_MS } from './connections.ts';
import type { DbConfig } from './runner.ts';

/** What was given to `createDb`. */
export type AttemptLimits = Required<Pick<DbConfig, 'transactionTimeoutMs' | 'answerTimeoutMs'>>;

/** BEGIN and the opener. */
const OPENING_MESSAGES = 2;
/** The last statement or the COMMIT, which the server may answer late, and a ROLLBACK after it. */
const CLOSING_MESSAGES = 2;

/**
 * For how long one `withTenantTx` can take at most, in milliseconds: a connection, its role check,
 * the opening, the transaction, and the answers that the gate still waits for behind its limit.
 *
 * Not in it: `idleInTransactionTimeoutMs`. A callback that hangs when the transaction ends is given up
 * that long after its last statement. With the default of 5 seconds the two answers cover it; whoever
 * raises it above them has to add it here.
 */
export const longestAttemptMs = ({ transactionTimeoutMs, answerTimeoutMs }: AttemptLimits) =>
  TIMEOUT_MS +
  CHECK_MESSAGES * CHECK_TIMEOUT_MS +
  (OPENING_MESSAGES + CLOSING_MESSAGES) * answerTimeoutMs +
  transactionTimeoutMs;
