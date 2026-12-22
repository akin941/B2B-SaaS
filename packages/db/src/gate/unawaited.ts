/**
 * Rejections of queries that nobody awaited. Kysely hands out a promise of its own, on which the
 * gate cannot listen, and an unheard rejection ends the process: one SQL error in the wrong place
 * would take every tenant's requests with it. The transaction itself is rejected in any case.
 * README.md says what the listener does beside others and with Node's own options.
 */

interface Watch {
  /** Errors the gate has thrown. */
  readonly errors: WeakSet<object>;
  /** Of each loaded copy of this package: does this code run in a transaction that has failed? */
  readonly failing: Set<() => boolean>;
  readonly listener: (reason: unknown) => void;
}

/**
 * Where the error was made: the first line of the stack that is neither ours nor a library's, else
 * the first of all. File and line only, and never the message, which is part of the stack and may
 * itself look like a line of it.
 */
function origin(reason: unknown): string | undefined {
  if (!(reason instanceof Error) || typeof reason.stack !== 'string') return undefined;
  const { message, stack } = reason;
  const start = stack.indexOf(message);
  if (start < 0) return undefined;
  const places = stack
    .slice(start + message.length)
    .split('\n')
    .flatMap(
      (line) =>
        /^\s+at (?:.*\()?((?:file:\/\/|node:|\/|[A-Z]:\\).*:\d+:\d+)\)?$/.exec(line)?.[1] ?? [],
    );
  const own = (place: string) =>
    !place.includes('/node_modules/') &&
    !place.startsWith('node:') &&
    !place.includes(import.meta.dirname);
  return places.find(own) ?? places[0];
}

/** For the whole process: two listeners would each leave an unrelated rejection to the other. */
const KEY = Symbol.for('@aibos/db/unawaited');

function createWatch(): Watch {
  const errors = new WeakSet<object>();
  const failing = new Set<() => boolean>();
  const listener = (reason: unknown): void => {
    const own = typeof reason === 'object' && reason !== null && errors.has(reason);
    // Node calls the listener in the asynchronous context of the rejection. A service that turns
    // the gate's error into one of its own is recognised by that.
    if (own || [...failing].some((inFailedTransaction) => inFailedTransaction())) {
      const { name, code } = (reason ?? {}) as { name?: unknown; code?: unknown };
      // No message: it may quote values.
      const what = [name, code].filter((part) => typeof part === 'string').join(' ');
      const place = origin(reason);
      const at = place === undefined ? '' : ` at ${place}`;
      process.emitWarning(`Nobody awaited work that failed in a tenant transaction: ${what}${at}`, {
        type: 'UnawaitedQueryWarning',
      });
      return;
    }
    // Anything else ends the process as it does without this listener, unless another one decides.
    if (process.listenerCount('unhandledRejection') === 1) throw reason;
  };
  return { errors, failing, listener };
}

const watch = ((globalThis as { [KEY]?: Watch | undefined })[KEY] ??= createWatch());

/** Marks an error of the gate: unheard, it becomes a warning. */
export function observed<T>(error: T): T {
  if (typeof error === 'object' && error !== null) watch.errors.add(error);
  return error;
}

/** From here on the error is the caller's own to handle. */
export function handOver(error: unknown): void {
  if (typeof error === 'object' && error !== null) watch.errors.delete(error);
}

export function watchUnawaited(inFailedTransaction: () => boolean): void {
  watch.failing.add(inFailedTransaction);
  if (!process.listeners('unhandledRejection').includes(watch.listener)) {
    process.on('unhandledRejection', watch.listener);
  }
}
