/**
 * How many passwords are hashed at once in this process, whoever asks. Each takes 128 MiB and a
 * thread that file access and name look-ups need as well.
 */
import { AppError } from '@aibos/contracts';

export interface HashLimits {
  readonly maxParallelHashes: number;
  /** For how long one may wait for its turn. */
  readonly hashWaitMs: number;
}

/** Too many at once: nothing was looked at, and nothing is held against anybody. */
export class AuthBusyError extends AppError {
  constructor() {
    super('UNAVAILABLE');
  }
}

let running = 0;
const waiting = new Set<() => void>();

async function turn({ maxParallelHashes, hashWaitMs }: HashLimits): Promise<void> {
  if (running < maxParallelHashes && waiting.size === 0) {
    running += 1;
    return;
  }
  const { promise, resolve, reject } = Promise.withResolvers<undefined>();
  const start = () => {
    resolve(undefined);
  };
  const timer = setTimeout(() => {
    waiting.delete(start);
    reject(new AuthBusyError());
  }, hashWaitMs);
  waiting.add(start);
  try {
    await promise;
  } finally {
    clearTimeout(timer);
  }
}

/** @throws AuthBusyError */
export async function withHashSlot<T>(limits: HashLimits, work: () => Promise<T>): Promise<T> {
  await turn(limits);
  try {
    return await work();
  } finally {
    // The slot goes to whoever has waited longest, or back.
    const [next] = waiting;
    if (next) {
      waiting.delete(next);
      next();
    } else running -= 1;
  }
}
