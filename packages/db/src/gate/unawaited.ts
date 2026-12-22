/**
 * Rejections of queries that nobody awaited. Kysely hands out a promise of its own, on which the
 * gate cannot listen, and an unheard rejection ends the process: one forgotten `await` would take
 * every tenant's requests with it. The transaction itself is rejected in any case.
 */

const errors = new WeakSet<object>();

/** Marks an error of the gate: unheard, it becomes a warning. */
export function observed<T>(error: T): T {
  if (typeof error === 'object' && error !== null) errors.add(error);
  return error;
}

/** From here on the error is the caller's own to handle. */
export function handOver(error: unknown): void {
  if (typeof error === 'object' && error !== null) errors.delete(error);
}

function onUnhandled(reason: unknown): void {
  if (typeof reason === 'object' && reason !== null && errors.has(reason)) {
    const { name, code } = reason as { name?: unknown; code?: unknown };
    // No message: it may quote values.
    const what = [name, code].filter((part) => typeof part === 'string').join(' ');
    process.emitWarning(`Nobody awaited a query that failed in a tenant transaction: ${what}`, {
      type: 'UnawaitedQueryWarning',
    });
    return;
  }
  // Anything else ends the process as it does without this listener, unless another one decides.
  if (process.listenerCount('unhandledRejection') === 1) throw reason;
}

export function watchUnawaited(): void {
  if (!process.listeners('unhandledRejection').includes(onUnhandled)) {
    process.on('unhandledRejection', onUnhandled);
  }
}
