/**
 * What a domain event looks like on its way from the change it reports to those who act on it. It
 * says that something happened and to which record; the consumer reads the record itself.
 */
import { z } from 'zod';
import { Actor, ID_PATTERN, RequestId, TenantId, uuid } from './context.ts';

export const EventId = uuid().brand('EventId');
export type EventId = z.infer<typeof EventId>;

/** `module.entity.verb`. app.create_event_consumer has the same pattern (packages/events). */
const EventType = z
  .string()
  .max(100)
  .regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){2}$/, { error: 'must be module.entity.verb' });
const EventVersion = z.int().min(1);

export interface EventEnvelope {
  readonly eventId: EventId;
  readonly type: string;
  readonly version: number;
  readonly tenantId: TenantId;
  readonly actor: Actor;
  readonly requestId: RequestId;
  /** ISO 8601, in UTC. */
  readonly occurredAt: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/** Strict, as `TenantContext` is. Of the payload it says no more than that it is an object. */
export const EventEnvelope: z.ZodType<EventEnvelope> = z.strictObject({
  eventId: EventId,
  type: EventType,
  version: EventVersion,
  tenantId: TenantId,
  actor: Actor,
  requestId: RequestId,
  occurredAt: z.iso.datetime(),
  payload: z.record(z.string(), z.unknown()),
});

/** The event cannot be defined like this. The message names the place in the schema. */
export class EventDefinitionError extends Error {
  override readonly name = 'EventDefinitionError';
}

export interface EventDefinition<S extends z.ZodType<object> = z.ZodType<object>> {
  readonly type: string;
  readonly version: number;
  readonly payload: S;
}
export type PayloadOf<E extends EventDefinition> = z.output<E['payload']>;

type Schema = z.core.$ZodType;
/** Every kind of schema and check there is, with the fields this file reads. */
interface Definition {
  readonly type: string;
  readonly checks?: readonly { readonly _zod: { readonly def: Check } }[];
  readonly coerce?: boolean;
  readonly pattern?: RegExp;
  readonly shape?: Readonly<Record<string, Schema>>;
  readonly catchall?: Schema;
  readonly element?: Schema;
  readonly innerType?: Schema;
  readonly options?: readonly Schema[];
  readonly values?: readonly unknown[];
  readonly entries?: Readonly<Record<string, unknown>>;
}
interface Check {
  readonly check: string;
  readonly pattern?: RegExp;
  readonly maximum?: number;
  readonly length?: number;
}

const definitionOf = (schema: Schema) => schema._zod.def as unknown as Definition;
const patternOf = (schema: Schema) => String(definitionOf(schema).pattern);

/** The only strings: what they match leaves no room for a word. By pattern, whatever it is called. */
const FIXED_FORMATS = new Set([
  String(ID_PATTERN),
  ...[z.uuid(), z.uuidv4(), z.uuidv7(), z.iso.date(), z.iso.datetime()].map(patternOf),
  patternOf(z.iso.datetime({ offset: true })),
]);
/** They refuse a value or let it through. `overwrite` (trim, for one) puts another in its place. */
const REFUSING_CHECKS = new Set([
  ...['greater_than', 'less_than', 'multiple_of', 'number_format'],
  ...['min_length', 'max_length', 'length_equals', 'custom'],
]);

/** `Infinity` is no length, and a job has no room for one that is not whole. */
const hasMaximumLength = (checks: NonNullable<Definition['checks']>): boolean =>
  checks.some(({ _zod: { def } }) =>
    Number.isSafeInteger(def.check === 'length_equals' ? def.length : def.maximum),
  );
/** JSON has no other numbers: it would write `null`, or not write at all. */
const isJsonNumber = (value: unknown): boolean =>
  typeof value === 'number' ? Number.isFinite(value) : typeof value !== 'bigint';

/**
 * Throws where the schema could let a text through that is not fixed here, or a list of any length.
 * Unknown is refused, a record among it. That a number is finite, `z.number` sees to by itself.
 */
function assertIdsAndCodes(schema: Schema, path: string, seen: Set<Schema>): void {
  if (seen.has(schema)) return;
  seen.add(schema);
  const { type, checks = [], coerce, ...def } = definitionOf(schema);
  const refuse = (why: string): never => {
    throw new EventDefinitionError(
      `${path}: ${why}. An event carries ids, enumerations, numbers and dates only`,
    );
  };
  if (coerce) refuse('a converted value');

  if (type === 'string') {
    const patterns = [def.pattern, ...checks.map(({ _zod }) => _zod.def.pattern)].filter(
      (pattern) => pattern !== undefined,
    );
    const fixed = patterns.length === 1 && FIXED_FORMATS.has(String(patterns[0]));
    // One pattern, and nothing else that could change what it has judged.
    if (!fixed || checks.length > (def.pattern ? 0 : 1)) refuse('a string that can hold any text');
    return;
  }
  for (const { _zod } of checks) {
    if (!REFUSING_CHECKS.has(_zod.def.check)) refuse(`a check of the kind ${_zod.def.check}`);
  }
  switch (type) {
    case 'number':
    case 'boolean':
      return;
    case 'enum':
    case 'literal':
      if (![...(def.values ?? []), ...Object.values(def.entries ?? {})].every(isJsonNumber)) {
        refuse('a number that JSON does not have');
      }
      return;
    case 'object':
      if (!def.catchall || definitionOf(def.catchall).type !== 'never') {
        refuse('an object that is not strict');
      }
      for (const [key, value] of Object.entries(def.shape ?? {})) {
        assertIdsAndCodes(value, `${path}.${key}`, seen);
      }
      return;
    case 'array':
      if (!hasMaximumLength(checks)) refuse('a list without a maximum length');
      if (def.element) assertIdsAndCodes(def.element, `${path}[]`, seen);
      return;
    case 'optional':
    case 'nullable':
    case 'readonly':
      if (def.innerType) assertIdsAndCodes(def.innerType, path, seen);
      return;
    case 'union':
      for (const option of def.options ?? []) assertIdsAndCodes(option, path, seen);
      return;
    default:
      refuse(`a schema of the kind ${type}`);
  }
}

const defined = new WeakSet<object>();

/** Whether `defineEvent` made it, so that its payload has been judged. */
export const isDefinedEvent = (event: object): boolean => defined.has(event);

/**
 * Declares an event. `payload` is a strict object of ids, enumerations, numbers and dates: no name,
 * free text, file content or secret, because jobs are kept outside row-level security and for longer
 * than the record. A list says how long it can be. Fields that change their meaning need a new `version`.
 *
 * @throws EventDefinitionError
 */
export function defineEvent<S extends z.ZodType<object>>(
  definition: EventDefinition<S>,
): EventDefinition<S> {
  const { type, version, payload } = definition;
  if (!EventType.safeParse(type).success) {
    throw new EventDefinitionError('The type of an event is module.entity.verb');
  }
  if (!EventVersion.safeParse(version).success) {
    throw new EventDefinitionError('The version of an event is a positive whole number');
  }
  if (definitionOf(payload).type !== 'object') {
    throw new EventDefinitionError('The payload of an event is a strict object');
  }
  assertIdsAndCodes(payload, 'payload', new Set());
  const event = Object.freeze({ type, version, payload });
  defined.add(event);
  return event;
}
