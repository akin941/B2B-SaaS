/**
 * The one place that makes a log line. A record holds a closed set of fields, each in a form that
 * can carry a name, a code, an id or a number, and nothing else: whatever else it is handed is
 * dropped and counted. A value that looks like a secret is replaced. Of an error: its name, its
 * code and the files and lines of its stack, never its message or what the database quoted.
 */
import { Secret } from '@aibos/config';
import { writeSync } from 'node:fs';

export type LogEntry = Readonly<Record<string, unknown>> & { readonly event: string };
export type Log = (entry: LogEntry) => void;

export const MAX_RECORD_BYTES = 4_096;
const REDACTED = '[redacted]';

/**
 * The shapes of scripts/ci/secret-rules.toml that a value shows by itself, by rule id; a test
 * keeps the two in step. The rules that need the name beside the value have nothing to match here:
 * a log field has no name of the caller's choosing.
 */
export const SECRET_PATTERNS: Readonly<Record<string, RegExp>> = {
  'aibos-private-key': /-----BEGIN[ A-Z0-9_-]{0,40}PRIVATE KEY(?: BLOCK)?-----/,
  'aibos-anthropic-key': /sk-ant-[A-Za-z0-9_-]{20,}/,
  'aibos-openai-key': /\bsk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{32,})/,
  'aibos-openrouter-key': /sk-or-[A-Za-z0-9_-]{20,}/,
  'aibos-github-token': /gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}/,
  'aibos-aws-access-key': /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/,
  'aibos-google-key': /AIza[0-9A-Za-z_-]{35}|GOCSPX-[0-9A-Za-z_-]{28}/,
  'aibos-slack-token':
    /xox[abposer]-[A-Za-z0-9-]{10,}|xapp-[0-9]-[A-Z0-9]+-[0-9]+-[a-z0-9]+|hooks\.slack\.com\/services\/T[A-Za-z0-9_]+\/B[A-Za-z0-9_]+\/[A-Za-z0-9_]+/,
  'aibos-stripe-key': /(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{32,}/,
  'aibos-npm-token': /npm_[A-Za-z0-9]{36}/,
  'aibos-cloudflare-prefixed-token': /\bcf(?:ut|at|k)_[A-Za-z0-9]{40,}/,
  'aibos-url-password':
    /\b[A-Za-z][A-Za-z0-9+.-]{1,30}:\/\/[^\s:/@"'<>]{0,100}:([^\s@"'<>]{1,200})@[A-Za-z0-9_$[{]/,
  'aibos-jwt': /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{8,}/,
};

const looksSecret = (text: string): boolean =>
  Object.values(SECRET_PATTERNS).some((pattern) => pattern.test(text));

type Check = (value: unknown) => boolean;
const text =
  (pattern: RegExp): Check =>
  (value) =>
    typeof value === 'string' && pattern.test(value);
const whole =
  (low: number, high: number): Check =>
  (value) =>
    Number.isInteger(value) && (value as number) >= low && (value as number) <= high;
/** Each item has the form, or has been replaced. */
const list =
  (items: number, item: Check): Check =>
  (value) =>
    Array.isArray(value) &&
    value.length <= items &&
    value.every((each) => each === REDACTED || item(each));

const uuid = text(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const name = text(/^[A-Za-z0-9_]{1,64}$/);
const word = text(/^[a-z][a-z0-9.-]{0,63}$/);

/** Every field a record can have beside `time`, `level`, `dropped` and `truncated`. */
const FIELDS: Readonly<Record<string, Check>> = {
  event: word,
  requestId: uuid,
  /** The route id, or the pattern of the route: never a path that a caller sent. */
  route: text(/^[A-Za-z0-9_.:/-]{1,128}$/),
  method: text(/^[A-Z]{3,10}$/),
  status: whole(100, 599),
  durationMs: whole(0, Number.MAX_SAFE_INTEGER),
  tenantId: uuid,
  actorType: text(/^(human|agent|system|support)$/),
  /** A person or a service by id, our own job by its name. */
  actorId: (value) => uuid(value) || word(value),
  code: name,
  sqlstate: text(/^[0-9A-Z]{5}$/),
  jobId: uuid,
  /** Of a job: the name of its queue, which is that of its consumer and stands in a migration. */
  queue: text(/^[a-z][a-z0-9_.]{0,99}$/),
  /** Why a job was not done, in a word of packages/events; `code` is that of the error. */
  reason: word,
  eventId: uuid,
  error: name,
  /** Files and lines of a stack. */
  at: list(8, text(/^(?:file:\/\/|node:|\/)[^\n]{0,250}$/)),
  port: word,
  check: word,
  /** Paths of a response schema. */
  fields: list(5, text(/^[A-Za-z0-9_.<>-]{0,100}$/)),
  count: whole(0, Number.MAX_SAFE_INTEGER),
};

/** File and line of the stack, after the message: a message can look like a stack line. */
function frames(error: Error): string[] {
  const { message, stack } = error;
  const start = typeof stack === 'string' ? stack.indexOf(message) : -1;
  if (stack === undefined || start < 0) return [];
  return stack
    .slice(start + message.length)
    .split('\n')
    .flatMap(
      (line) => /^\s+at (?:.*\()?((?:file:\/\/|node:|\/).*:\d+):\d+\)?$/.exec(line)?.[1] ?? [],
    )
    .slice(0, 8);
}

const plain = (value: unknown): string | undefined => (name(value) ? (value as string) : undefined);

/** The first SQLSTATE of an error or of what caused it: the gate wraps the driver's errors. */
function sqlstate(error: unknown): string | undefined {
  let next = error;
  for (let depth = 0; depth < 4 && typeof next === 'object' && next !== null; depth++) {
    const { code, severity, cause } = next as Record<string, unknown>;
    // A Node code such as EPIPE has five letters too; only the server's errors have a severity.
    if (typeof code === 'string' && typeof severity === 'string') return code;
    next = cause;
  }
  return undefined;
}

/** What `read` gives, or nothing where it throws: an error's getters are anybody's code. */
function safe<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

const isError = (value: unknown): value is Error => safe(() => value instanceof Error) === true;

/** It never throws: what cannot be read of an error is left out. */
export function errorFields(error: unknown): Record<string, unknown> {
  if (!isError(error)) return { error: typeof error };
  return {
    error: safe(() => plain(error.name)),
    code: safe(() => plain((error as { code?: unknown }).code)),
    sqlstate: safe(() => sqlstate(error)),
    at: safe(() => frames(error)),
  };
}

const redacted = (value: unknown): unknown => {
  if (value instanceof Secret) return REDACTED;
  if (typeof value === 'string') return looksSecret(value) ? REDACTED : value;
  return Array.isArray(value) ? value.map(redacted) : value;
};

const LEVELS = ['info', 'warn', 'error'];
/** Of the events that say that something failed, where their caller names no level. */
const FAILURES: Readonly<Record<string, string>> = {
  'request-failed': 'error',
  'response-mismatch': 'error',
  'port-failed': 'error',
  'not-ready': 'warn',
  'log-failed': 'error',
  'job-failed': 'warn',
  'job-rejected': 'error',
  'job-dead-lettered': 'error',
  'queue-error': 'error',
  'queue-warning': 'warn',
  'queue-without-consumer': 'warn',
};

/** The record of an entry: only what the closed set lets through. */
export function logRecord(entry: LogEntry, now = new Date()): Record<string, unknown> {
  const { level, error, ...given } = entry as Record<string, unknown>;
  // An error handed over whole is taken apart here: nothing but what `errorFields` says of it.
  const all: Record<string, unknown> = isError(error)
    ? { ...errorFields(error), ...given }
    : { ...given, error };
  const record: Record<string, unknown> = {
    time: now.toISOString(),
    level: LEVELS.includes(level as string) ? level : (FAILURES[entry.event] ?? 'info'),
  };
  let dropped = 0;
  for (const [field, value] of Object.entries(all)) {
    if (value === undefined) continue;
    const check = Object.hasOwn(FIELDS, field) ? FIELDS[field] : undefined;
    const safe = check && redacted(value);
    if (check && (safe === REDACTED || check(safe))) record[field] = safe;
    else dropped += 1;
  }
  if (dropped > 0) record['dropped'] = dropped;
  if (Buffer.byteLength(JSON.stringify(record)) <= MAX_RECORD_BYTES) return record;
  const small: Record<string, unknown> = { truncated: true };
  for (const field of ['time', 'level', 'event', 'requestId', 'route', 'tenantId', 'code']) {
    if (record[field] === undefined) continue;
    small[field] = record[field];
    if (Buffer.byteLength(JSON.stringify(small)) > MAX_RECORD_BYTES)
      Reflect.deleteProperty(small, field);
  }
  return small;
}

const LOG_FAILED = '{"event":"log-failed"}\n';

/** One line, ending in a newline. It never throws. */
export function logLine(entry: LogEntry): string {
  try {
    return `${JSON.stringify(logRecord(entry))}\n`;
  } catch {
    return LOG_FAILED;
  }
}

export const stderrLog: Log = (entry) => {
  process.stderr.write(logLine(entry));
};

/** A log that never fails who calls it: whatever a logger does, a request goes on. */
export function safely(log: Log): Log {
  const lastResort = () => {
    try {
      process.stderr.write(LOG_FAILED);
    } catch {
      // Nowhere left to say it.
    }
  };
  // It says `void`, and may still hand back a promise.
  const heard: (entry: LogEntry) => unknown = log;
  return (entry) => {
    try {
      // A logger that turns out to be asynchronous must not reject unheard: that ends the process.
      const result = heard(entry);
      if (result instanceof Promise) result.catch(lastResort);
    } catch {
      lastResort();
    }
  };
}

/** Written before the process ends, so at once and not queued. */
const fatalLog: Log = (entry) => {
  writeSync(2, logLine(entry));
};

/**
 * For the composition root: what nobody handled is written through the log, and the process ends
 * with 1, as it would have without this. Node would print the error's message itself. An
 * unhandled rejection arrives here too, and not told apart: only the listener of packages/db hears
 * those, and it throws every one that is not of its own queries.
 */
export function endOnUncaught(log: Log = fatalLog): void {
  process.on('uncaughtException', (error) => {
    try {
      // The error itself, for the one function to take apart; what is no Error is only typed.
      const what = isError(error) ? { error } : errorFields(error);
      log({ ...what, event: 'uncaught', level: 'error' });
    } finally {
      process.exit(1);
    }
  });
}
