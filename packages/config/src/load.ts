/**
 * The configuration of a process, or no process: every problem is an error, and there is no
 * fallback for a secret.
 */
import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { Secret } from './secret.ts';

export interface ConfigProblem {
  /** The environment variable. */
  readonly name: string;
  readonly problem: string;
}

/** Names every problem at once, and never a value: a mistyped variable may hold the secret. */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';
  readonly problems: readonly ConfigProblem[];

  constructor(problems: readonly ConfigProblem[]) {
    super(`Invalid configuration: ${problems.map((p) => `${p.name} ${p.problem}`).join('; ')}`);
    this.problems = problems;
  }
}

const secretSchemas = new WeakSet<object>();

/**
 * Marks a variable `NAME` as a secret: its value is the content of the file named by `NAME_FILE`.
 * It is always required; `optional()` or a default on it is refused.
 */
export function secret() {
  const schema = z.instanceof(Secret);
  secretSchemas.add(schema);
  return schema;
}

const isPlaceholder = (value: string): boolean => /^(changeme|<.*>)$/is.test(value.trim());

/** Group and everybody. */
const WRITABLE_BY_OTHERS = 0o022;

function readSecret(name: string, env: Env): Secret | ConfigProblem {
  const file = `${name}_FILE`;
  if (env[name] !== undefined) {
    return { name, problem: `must not be set: a secret comes from the file named by ${file}` };
  }
  const path = env[file];
  if (path === undefined || path === '') return { name: file, problem: 'is missing' };
  let content: string;
  let mode: number;
  try {
    // One opening, so that the mode is that of the file that was read.
    const opened = openSync(path, 'r');
    try {
      ({ mode } = fstatSync(opened));
      content = readFileSync(opened, 'utf8');
    } finally {
      closeSync(opened);
    }
  } catch {
    // Not the path: someone may have put the secret itself there.
    return { name: file, problem: 'names a file that cannot be read' };
  }
  // Whoever can write it chooses the secret.
  if ((mode & WRITABLE_BY_OTHERS) !== 0) {
    return { name: file, problem: 'names a file that others than its owner can write' };
  }
  const value = content.replace(/\r?\n$/, '');
  if (value.trim() === '') return { name: file, problem: 'names an empty file' };
  if (isPlaceholder(value)) return { name: file, problem: 'names a file with a placeholder' };
  return new Secret(value);
}

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Reads the variables that `schema` names and nothing else.
 * @throws ConfigError
 */
export function loadConfig<S extends z.ZodObject>(schema: S, env: Env): Readonly<z.output<S>> {
  const problems: ConfigProblem[] = [];
  const values: Record<string, unknown> = {};
  for (const [name, field] of Object.entries<unknown>(schema.shape)) {
    if (secretSchemas.has(field as object)) {
      const result = readSecret(name, env);
      if (result instanceof Secret) values[name] = result;
      else problems.push(result);
      continue;
    }
    let inner = field;
    while (inner instanceof z.ZodType) {
      if (secretSchemas.has(inner)) throw new TypeError(`${name}: a secret is always required`);
      inner = 'innerType' in inner.def ? inner.def.innerType : undefined;
    }
    const value = env[name];
    // An empty variable is how a shell or a Compose file writes "not set".
    if (value === undefined || value === '') continue;
    if (isPlaceholder(value)) problems.push({ name, problem: 'is a placeholder' });
    else values[name] = value;
  }

  const parsed = schema.safeParse(values);
  if (parsed.success && problems.length === 0) return Object.freeze(parsed.data);
  const known = new Set(problems.map((p) => p.name.replace(/_FILE$/, '')));
  for (const { path } of parsed.error?.issues ?? []) {
    const name = path.length > 0 ? String(path[0]) : 'configuration';
    if (known.has(name)) continue;
    known.add(name);
    // Not the message of the schema: it may quote the value.
    const missing = name in schema.shape && !(name in values);
    problems.push({ name, problem: missing ? 'is missing' : 'is not valid' });
  }
  throw new ConfigError(problems);
}
