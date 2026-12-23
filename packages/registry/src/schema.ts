/**
 * Which Zod schemas a route may declare. An allow-list: anything that could let an undeclared
 * field through, in either direction, or swallow a failed check, is refused when the route is
 * defined.
 */
import type { z } from 'zod';

export interface SchemaField {
  /** Dotted path from the top of the schema; arrays and unions are passed through. */
  readonly path: string;
  readonly name: string;
}

export interface Walked {
  readonly fields: readonly SchemaField[];
  /** The paths at which some node, wherever it sits, validates a UUID. */
  readonly uuids: ReadonlySet<string>;
}

export type Direction = 'request' | 'response';

interface Def {
  type: string;
  coerce?: boolean;
  format?: string;
  pattern?: RegExp;
  checks?: z.core.$ZodCheck[];
  catchall?: z.ZodType;
  shape?: Record<string, z.ZodType>;
  element?: z.ZodType;
  items?: z.ZodType[];
  rest?: z.ZodType | null;
  options?: z.ZodType[];
  innerType?: z.ZodType;
  check?: string;
  parts?: unknown[];
  in?: z.ZodType;
  out?: z.ZodType;
}

export const definitionOf = (schema: z.ZodType): Def => schema._zod.def;

const SCALARS = new Set([
  'string',
  'number',
  'boolean',
  'null',
  'literal',
  'enum',
  'template_literal',
]);
const WRAPPERS = new Set(['optional', 'nullable', 'readonly', 'nonoptional']);
/** They change what is there: fine for what comes in, not for what is promised to go out. */
const REQUEST_ONLY = new Set(['default', 'prefault', 'pipe', 'transform']);

/**
 * A check of these can change the value after the object around it was found strict: in a
 * response that would let an undeclared field out.
 */
const CHANGING_CHECKS = new Set(['overwrite', 'custom']);

const SAMPLE = '0190a8f0-7b3a-7c21-9d4e-5f6a7b8c9d0e';

/** It takes a UUID, and neither one without its dashes nor one with a letter that is no digit. */
const uuidPattern = (pattern: RegExp): boolean => {
  const takes = (value: string) => new RegExp(pattern.source, pattern.flags).test(value);
  return (
    pattern.source.includes('{8}-') ||
    (takes(SAMPLE) && !takes(SAMPLE.replaceAll('-', '')) && !takes(SAMPLE.replace('a', 'g')))
  );
};

/** The definition of a schema and of each check on it. */
const withChecks = (def: Def): Def[] => [
  def,
  ...(def.checks ?? []).map((check) => check._zod.def as unknown as Def),
];

/** `z.uuid()`, or a string with a UUID format or pattern, as the id types of contracts have. */
const isUuid = (def: Def): boolean =>
  def.type === 'string' &&
  withChecks(def).some(
    ({ format, pattern }) =>
      format === 'uuid' || format === 'guid' || (pattern !== undefined && uuidPattern(pattern)),
  );

/**
 * Every object field of the schema, and every place that holds a UUID.
 * @throws TypeError for a kind of schema that a route may not declare
 */
export function walkSchema(schema: z.ZodType, direction: Direction): Walked {
  const fields: SchemaField[] = [];
  const uuids = new Set<string>();
  /** A recursive schema is walked once on each branch. */
  const open = new Set<z.ZodType>();

  const walk = (node: z.ZodType, path: readonly string[]): void => {
    if (open.has(node)) return;
    open.add(node);
    const def = definitionOf(node);
    const where = path.join('.') || 'the top';
    const refuse = (what: string): never => {
      throw new TypeError(`${direction} schema at ${where}: ${what}`);
    };

    if (direction === 'response') {
      if (REQUEST_ONLY.has(def.type)) refuse(`"${def.type}" is not allowed in a response`);
      for (const { check } of withChecks(def)) {
        if (check !== undefined && CHANGING_CHECKS.has(check)) {
          refuse(`a "${check}" check could change what was validated`);
        }
      }
    }
    if (isUuid(def)) uuids.add(path.join('.'));
    if (SCALARS.has(def.type)) {
      // It would turn whatever it is given, an error object included, into a value.
      if (def.coerce === true && direction === 'response') refuse('coercion is not allowed');
      for (const part of def.parts ?? []) {
        if (typeof part === 'object' && part !== null) walk(part as z.ZodType, path);
      }
    } else if (def.type === 'object') {
      if (!def.catchall || definitionOf(def.catchall).type !== 'never') {
        refuse('every object is a z.strictObject');
      }
      for (const [name, child] of Object.entries(def.shape ?? {})) {
        fields.push({ path: [...path, name].join('.'), name });
        walk(child, [...path, name]);
      }
    } else if (def.type === 'array' && def.element) {
      walk(def.element, path);
    } else if (def.type === 'tuple') {
      for (const item of def.items ?? []) walk(item, path);
      if (def.rest) walk(def.rest, path);
    } else if (def.type === 'union') {
      for (const option of def.options ?? []) walk(option, path);
    } else if (def.type === 'lazy') {
      // The very schema that Zod will parse with: a getter may answer differently the next time.
      walk((node as z.ZodLazy)._zod.innerType as z.ZodType, path);
    } else if (def.type === 'pipe' && def.in && def.out) {
      walk(def.in, path);
      walk(def.out, path);
    } else if ((WRAPPERS.has(def.type) || REQUEST_ONLY.has(def.type)) && def.innerType) {
      walk(def.innerType, path);
    } else if (def.type !== 'transform') {
      refuse(`"${def.type}" is not allowed`);
    }
    open.delete(node);
  };

  walk(schema, []);
  return { fields, uuids };
}
