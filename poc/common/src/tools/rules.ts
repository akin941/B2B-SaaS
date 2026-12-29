// The protective decisions of the executor, one function each. The executor takes them as a value
// so that a test can switch one off and see its checks turn red. Production code has one set.
import type { TenantContext } from '@aibos/contracts';
import type { z } from 'zod';
import type { Access, Permission, Stamp } from './access.js';
import { canonicalJson, canonicalValue } from './canonical.js';
import type { Change, RecordVersion } from './definitions.js';
import type { ProposalState } from './tables.js';

export interface Rules {
  /** Whom a call acts for. The arguments never say. */
  context(bound: TenantContext, args: unknown): TenantContext;
  /** The arguments in canonical form, checked by the schema. Throws where they are refused. */
  parse(schema: z.ZodType, args: unknown): unknown;
  permits(access: Access, permission: Permission): boolean;
  reaches(access: Access, permission: Permission, record: Stamp): boolean;
  /** The taint marker of a proposal, from what is stored with the run. */
  marker(storedTaint: boolean): boolean;
  /** Single use. */
  awaiting(state: ProposalState): boolean;
  unexpired(expiresAt: Date, now: Date): boolean;
  /** The hash the approver saw is that of the proposal. */
  presented(argsHash: string, stored: string): boolean;
  /** The stored arguments are still those that were hashed. */
  intact(recomputed: string, stored: string): boolean;
  current(stored: readonly RecordVersion[], present: readonly RecordVersion[]): boolean;
  /** What the approver saw (the recipient of a send among it) is what would happen now. */
  unchanged(stored: unknown, present: readonly Change[]): boolean;
  /** Whether an execution claims a row for its idempotency key. */
  readonly idempotencyRow: boolean;
  /** Whether the sender of a stored intent has certainly given up. */
  abandoned(leaseUntil: Date, now: Date): boolean;
  /** Whether an intent is still this sender's: no one has claimed it since. */
  holds(stored: string | null, mine: string): boolean;
  /** Whether the lease still covers a whole send. */
  leaseLeft(leftMs: number, neededMs: number): boolean;
  /** Whether no send of this intent was permitted before. */
  firstSend(sends: number): boolean;
}

export const RULES: Rules = Object.freeze({
  context: (bound) => bound,
  parse: (schema, args) => schema.parse(canonicalValue(args)),
  permits: (access, permission) => access.has(permission),
  reaches: (access, permission, record) => access.reaches(permission, record),
  marker: (storedTaint) => storedTaint,
  awaiting: (state) => state === 'awaiting_approval',
  unexpired: (expiresAt, now) => now.getTime() < expiresAt.getTime(),
  presented: (argsHash, stored) => argsHash === stored,
  intact: (recomputed, stored) => recomputed === stored,
  current: (stored, present) => canonicalJson(stored) === canonicalJson(present),
  unchanged: (stored, present) => canonicalJson(stored) === canonicalJson(present),
  idempotencyRow: true,
  abandoned: (leaseUntil, now) => now.getTime() > leaseUntil.getTime(),
  holds: (stored, mine) => stored === mine,
  leaseLeft: (leftMs, neededMs) => leftMs >= neededMs,
  firstSend: (sends) => sends === 0,
} satisfies Rules);
