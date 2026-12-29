/** A job that will never be right: it is not tried again. */
import type { ActorProblem } from '../actors.ts';

export type RejectReason =
  | 'no-tenant'
  | 'no-actor'
  | 'invalid-envelope'
  | 'unknown-event'
  | 'unknown-version'
  | 'invalid-payload'
  | ActorProblem
  | 'unknown-tenant'
  | 'tenant-suspended'
  | 'no-membership'
  | 'membership-external'
  | 'membership-inactive'
  | 'person-disabled';

/** The reason is a word of this file: nothing the job contains is repeated. */
export class JobRejectedError extends Error {
  override readonly name = 'JobRejectedError';
  readonly reason: RejectReason;

  constructor(reason: RejectReason) {
    super(reason);
    this.reason = reason;
  }
}
