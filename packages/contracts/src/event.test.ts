import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  defineEvent,
  EventDefinitionError,
  EventEnvelope,
  isDefinedEvent,
  newId,
  TenantId,
} from './index.ts';

const define = (payload: z.ZodType) =>
  defineEvent({ type: 'work.task.closed', version: 1, payload: payload as z.ZodType<object> });
const withField = (field: z.ZodType) => define(z.strictObject({ field }));

describe('defineEvent', () => {
  it('keeps what it was given, frozen, and knows its own', () => {
    const payload = z.strictObject({ taskId: TenantId });
    const event = defineEvent({ type: 'work.task.closed', version: 2, payload });
    expect(event).toEqual({ type: 'work.task.closed', version: 2, payload });
    expect(Object.isFrozen(event)).toBe(true);
    expect(isDefinedEvent(event)).toBe(true);
    expect(isDefinedEvent({ ...event })).toBe(false);
  });

  it.each([
    ['an id of ours', TenantId],
    ['a uuid', z.uuid()],
    ['an enumeration', z.enum(['open', 'closed'])],
    ['a literal', z.literal('fixed')],
    ['a whole number', z.int().min(0).max(10)],
    ['a number', z.number()],
    ['a boolean', z.boolean()],
    ['a date', z.iso.date()],
    ['a point in time', z.iso.datetime()],
    ['a point in time with an offset', z.iso.datetime({ offset: true })],
    ['a list of ids', z.array(z.uuid()).max(5)],
    ['a list of three', z.array(z.int()).length(3)],
    ['a list of lists, each with its length', z.array(z.array(z.int()).max(5)).max(5)],
    ['a literal number', z.literal(5)],
    ['an optional id', z.uuid().optional()],
    ['an id or null', z.uuid().nullable()],
    ['a strict object', z.strictObject({ id: z.uuid() }).refine(() => true)],
    ['one of several', z.union([z.uuid(), z.int()])],
  ])('takes %s', (_, field) => {
    expect(() => withField(field)).not.toThrow();
  });

  it.each([
    ['a string', z.string()],
    ['a short string', z.string().max(10)],
    ['a string of a pattern', z.string().regex(/^.*$/)],
    ['an address', z.email()],
    ['a link', z.url()],
    ['a uuid whose pattern was replaced', z.uuid({ pattern: /.*/ } as object)],
    ['a format of its own that calls itself uuid', z.stringFormat('uuid', () => true)],
    ['an id that is changed afterwards', z.uuid().overwrite(() => 'any text')],
    ['an id of ours that is changed afterwards', TenantId.overwrite(() => 'any text' as never)],
    ['an id with a word in its place', z.uuid().transform(() => 'any text')],
    ['an id that falls back to a text', z.uuid().catch('any text')],
    ['an id that is a text by default', z.uuid().default('any text')],
    ['a converted value', z.coerce.string()],
    ['a converted number', z.coerce.number()],
    ['anything', z.any()],
    ['something unknown', z.unknown()],
    ['any JSON', z.json()],
    ['a record', z.record(z.string(), z.int())],
    ['a record of three', z.record(z.enum(['a', 'b', 'c']), z.int())],
    ['a list of any length', z.array(z.uuid())],
    ['a list with a least length alone', z.array(z.uuid()).min(1)],
    ['a list of endless length', z.array(z.uuid()).max(Infinity)],
    ['an unbounded list in a bounded one', z.array(z.array(z.int())).max(5)],
    ['an optional list of any length', z.array(z.int()).optional()],
    ['an endless literal', z.literal(Infinity)],
    ['a literal that is no number', z.literal([1, NaN])],
    ['a literal beyond JSON', z.literal(1n)],
    ['an enumeration with an endless value', z.enum({ all: Infinity })],
    ['a custom check alone', z.custom<string>(() => true)],
    ['a template', z.templateLiteral(['x', z.string()])],
    ['an optional string', z.string().optional()],
    ['a string or null', z.string().nullable()],
    ['a list of strings', z.array(z.string()).max(5)],
    ['a string among others', z.union([z.uuid(), z.string()])],
    [
      'a string further down',
      z.strictObject({ deep: z.array(z.strictObject({ a: z.string() })).max(5) }),
    ],
    ['a string behind a promise of one', z.lazy(() => z.string())],
    ['an object that takes more fields', z.object({ id: z.uuid() })],
    ['an object that keeps more fields', z.looseObject({ id: z.uuid() })],
  ])('refuses %s', (_, field) => {
    expect(() => withField(field)).toThrow(EventDefinitionError);
  });

  // `defineEvent` relies on it: a kind of number that lets them through would be a new kind.
  it.each([
    ['endless', Infinity],
    ['endless below', -Infinity],
    ['none', NaN],
    ['too big for JavaScript', JSON.parse('1e400') as number],
  ])('makes an event that takes no number that is %s', (_, value) => {
    const { payload } = withField(z.number());
    expect(payload.safeParse({ field: 1.5 }).success).toBe(true);
    expect(payload.safeParse({ field: value }).success).toBe(false);
  });

  it('names the place and nothing else', () => {
    const deep = z.strictObject({ list: z.array(z.strictObject({ note: z.string() })).max(5) });
    expect(() => define(deep)).toThrow('payload.list[].note: a string that can hold any text');
  });

  it.each([
    ['a payload that is no object', { payload: z.uuid() as never }],
    ['a payload that is not strict', { payload: z.object({ id: z.uuid() }) }],
    ['a type of two parts', { type: 'work.closed' }],
    ['a type with capitals', { type: 'work.Task.closed' }],
    ['a type with free text', { type: 'work.task.closed by somebody' }],
    ['version 0', { version: 0 }],
    ['half a version', { version: 1.5 }],
  ])('refuses %s', (_, change) => {
    const payload = z.strictObject({ id: z.uuid() });
    expect(() => defineEvent({ type: 'work.task.closed', version: 1, payload, ...change })).toThrow(
      EventDefinitionError,
    );
  });
});

describe('the envelope', () => {
  const envelope = (change: object = {}) => ({
    ...{ eventId: newId(), type: 'work.task.closed', version: 1, tenantId: newId() },
    actor: { type: 'human', userId: newId(), membershipId: newId() },
    ...{ requestId: newId(), occurredAt: new Date().toISOString(), payload: { id: newId() } },
    ...change,
  });

  it('is taken as it is', () => {
    const value = envelope();
    expect(EventEnvelope.parse(value)).toEqual(value);
  });

  it.each<[string, object]>([
    ...Object.keys(envelope()).map((key): [string, object] => [
      `without ${key}`,
      { [key]: undefined },
    ]),
    ['with a field more', { note: 'x' }],
    ['with a field more in the actor', { actor: { type: 'system', name: 'x', tenantId: newId() } }],
    ['of version 0', { version: 0 }],
    ['with a version as text', { version: '1' }],
    ['with an id in capitals', { tenantId: newId().toUpperCase() }],
    ['with a time that is none', { occurredAt: 'yesterday' }],
    ['with a list as payload', { payload: [] }],
    ['with a text as payload', { payload: 'x' }],
  ])('is refused %s', (_, change) => {
    expect(EventEnvelope.safeParse(envelope(change)).success).toBe(false);
  });
});
