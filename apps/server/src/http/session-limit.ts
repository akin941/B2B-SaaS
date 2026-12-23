/**
 * How much one session may ask in a minute, told before anything is looked up for its tenant. In
 * memory, so per process and gone with it; bounded, as `Counter` is.
 */
import { AppError } from '@aibos/contracts';
import { Counter, type ResolvedSession } from '@aibos/identity';
import type { RouteDefinition } from '@aibos/registry';

const WINDOW_MS = 60_000;

export interface SessionLimits {
  readonly requestsPerMinute: number;
  /** Refusals by the policy: each is a transaction and a row in the audit. */
  readonly denialsPerMinute: number;
}

/** The same answer for either limit: how long to wait, and nothing of which it was. */
export class LimitExceeded extends AppError {
  readonly session: ResolvedSession;
  /** The first refusal of this session in a minute: one event stands for all of them. */
  readonly first: boolean;
  readonly retryAfterSeconds: number;

  constructor(session: ResolvedSession, first: boolean, retryAfterMs: number) {
    super('RATE_LIMITED');
    this.session = session;
    this.first = first;
    this.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  }
}

export class SessionLimiter {
  readonly #requests: Counter;
  readonly #denials: Counter;
  readonly #events = new Counter({ max: 1, windowMs: WINDOW_MS });

  constructor({ requestsPerMinute, denialsPerMinute }: SessionLimits) {
    this.#requests = new Counter({ max: requestsPerMinute, windowMs: WINDOW_MS });
    this.#denials = new Counter({ max: denialsPerMinute, windowMs: WINDOW_MS });
  }

  /**
   * Counts a request of a session that is there.
   * @throws LimitExceeded
   */
  admit(session: ResolvedSession, { access, endsSession }: RouteDefinition): void {
    // Not the route that ends the session: whoever shares a stolen cookie could otherwise use the
    // count up, again and again, and keep its owner from ending it.
    if (endsSession === undefined) this.#take(this.#requests, session);
    const { sessionId } = session;
    if (access.kind === 'tenant' && !this.#denials.allows(sessionId)) {
      throw this.#exceeded(this.#denials, session);
    }
  }

  /**
   * Counts a refusal by the policy, before it is written: of many at once no more are written than
   * the limit says.
   * @throws LimitExceeded
   */
  denied(session: ResolvedSession): void {
    this.#take(this.#denials, session);
  }

  #take(counter: Counter, session: ResolvedSession): void {
    if (!counter.allows(session.sessionId)) throw this.#exceeded(counter, session);
    counter.take(session.sessionId);
  }

  #exceeded(counter: Counter, session: ResolvedSession): LimitExceeded {
    const { sessionId } = session;
    const first = this.#events.allows(sessionId);
    if (first) this.#events.take(sessionId);
    return new LimitExceeded(session, first, counter.refuse(sessionId).retryAfterMs);
  }
}
