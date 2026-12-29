/** How long the gate waits for the server, and what becomes of a connection that does not answer. */
import type pg from 'pg';

/** The connection was silent for too long. It never leaves the gate as it is. */
export class Unanswered extends Error {
  override readonly name = 'Unanswered';

  constructor() {
    super('The server did not answer in time');
  }
}

/** At once, whatever is open on it. `end()` alone may wait for the other side, which is silent. */
export function destroy(client: pg.ClientBase): void {
  // `Client` has it, which is what the pool hands out; the type of what it hands out does not say so.
  (client as unknown as Pick<pg.Client, 'connection'>).connection.stream.destroy();
}

/**
 * The answer, or `Unanswered` and no connection: from then on every query on `client` fails.
 *
 * Not the driver's `query_timeout`: where this process was busy for longer than the limit, that one
 * strikes before the answer is read that has long been there. The immediate comes after the reading.
 */
export async function answerWithin<T>(
  limitMs: number,
  client: pg.ClientBase,
  answer: Promise<T>,
): Promise<T> {
  const { promise: late, reject } = Promise.withResolvers<never>();
  let giveUp: NodeJS.Immediate | undefined;
  const timer = setTimeout(() => {
    giveUp = setImmediate(() => {
      destroy(client);
      reject(new Unanswered());
    });
  }, limitMs);
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
    clearImmediate(giveUp);
  }
}
