/** Who acts on an event. */
import {
  isDefinedEvent,
  type EventDefinition,
  type PayloadOf,
  type TenantContext,
} from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';

type OneOrMore = EventDefinition | readonly [EventDefinition, ...EventDefinition[]];
type PayloadFor<E extends OneOrMore> = E extends EventDefinition
  ? PayloadOf<E>
  : E extends readonly (infer Each extends EventDefinition)[]
    ? PayloadOf<Each>
    : never;

export interface ConsumerDefinition<E extends OneOrMore = OneOrMore> {
  /**
   * `module.purpose`: the name of its queue, which a migration makes with
   * `app.create_event_consumer`, and of its rows in `app.processed_event`. It never changes: under a
   * new name every event would be new.
   */
  readonly name: string;
  /**
   * The event, or the versions of it that are accepted: any other one is refused. A consumer accepts
   * the new version before anybody publishes it (README.md).
   */
  readonly event: E;
  /**
   * Acts on one event, in a transaction of the tenant it belongs to. The tenant, the membership and
   * the person were verified in this transaction, and the note that the event is done is written in
   * it too: both are committed or neither is, and a second delivery never gets here.
   *
   * - Everything it does goes through `tx`. An effect outside the database cannot be taken back with
   *   the transaction, and may happen only after a confirmed commit: not here.
   * - It reads the record itself: the payload names it, and it may have changed since.
   * - An error rolls everything back; the event is tried again, a limited number of times.
   * - Nobody has checked yet whether the actor MAY do this: permissions come with the policy engine
   *   (A2). Until then a consumer does only what the publisher was already allowed to cause.
   */
  handle(tx: TenantTx, ctx: TenantContext, payload: PayloadFor<E>): Promise<void>;
}

/** A consumer of whatever event: what the worker holds. */
export interface Consumer {
  readonly name: string;
  readonly type: string;
  /** Of one type, each version once. */
  readonly events: readonly EventDefinition[];
  handle(tx: TenantTx, ctx: TenantContext, payload: object): Promise<void>;
}

/** app.create_event_consumer has the same pattern. */
const NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

const isOne = (event: OneOrMore): event is EventDefinition => 'payload' in event;

export function defineConsumer<const E extends OneOrMore>(
  definition: ConsumerDefinition<E>,
): Consumer {
  const { name, event } = definition;
  const events: readonly EventDefinition[] = isOne(event) ? [event] : event;
  const type = events[0]?.type ?? '';
  if (!NAME.test(name) || name.length > 100) {
    throw new TypeError('The name of a consumer is module.purpose');
  }
  if (!events.every(isDefinedEvent)) {
    throw new TypeError('The event of a consumer is one of defineEvent');
  }
  const versions = new Set(events.map(({ version }) => version));
  if (versions.size < events.length || events.some((other) => other.type !== type)) {
    throw new TypeError('A consumer has one event, and each version of it once');
  }
  return Object.freeze({
    ...{ name, type, events: Object.freeze([...events]) },
    // The worker has parsed the payload with the schema of the version it came with.
    handle: (tx: TenantTx, ctx: TenantContext, payload: object) =>
      definition.handle(tx, ctx, payload as PayloadFor<E>),
  });
}
