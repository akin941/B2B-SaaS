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
  /** The field holds a UUID, whatever it is called. */
  readonly uuid: boolean;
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
  getter?: () => z.ZodType;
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

/** `z.uuid()`, or a string with a UUID format or pattern, as the id types of contracts have. */
function isUuid(schema: z.ZodType): boolean {
  const def = definitionOf(schema);
  const inner = def.innerType ?? def.element;
  if (inner) return isUuid(inner);
  if (def.type !== 'string') return false;
  return [def, ...(def.checks ?? []).map((check) => check._zod.def as unknown as Def)].some(
    ({ format, pattern }) =>
      format === 'uuid' || format === 'guid' || pattern?.source.includes('{8}-') === true,
  );
}

/**
 * Every object field of the schema.
 * @throws TypeError for a kind of schema that a route may not declare
 */
export function fieldsOf(schema: z.ZodType, direction: Direction): SchemaField[] {
  const fields: SchemaField[] = [];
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

    if (REQUEST_ONLY.has(def.type) && direction === 'response') {
      refuse(`"${def.type}" is not allowed in a response`);
    }
    if (SCALARS.has(def.type)) {
      // It would turn whatever it is given, an error object included, into a value.
      if (def.coerce === true && direction === 'response') refuse('coercion is not allowed');
    } else if (def.type === 'object') {
      if (!def.catchall || definitionOf(def.catchall).type !== 'never') {
        refuse('every object is a z.strictObject');
      }
      for (const [name, child] of Object.entries(def.shape ?? {})) {
        fields.push({ path: [...path, name].join('.'), name, uuid: isUuid(child) });
        walk(child, [...path, name]);
      }
    } else if (def.type === 'array' && def.element) {
      walk(def.element, path);
    } else if (def.type === 'tuple') {
      for (const item of def.items ?? []) walk(item, path);
      if (def.rest) walk(def.rest, path);
    } else if (def.type === 'union') {
      for (const option of def.options ?? []) walk(option, path);
    } else if (def.type === 'lazy' && def.getter) {
      walk(def.getter(), path);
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
  return fields;
}
