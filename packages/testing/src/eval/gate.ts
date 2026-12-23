/**
 * A delay that a test ends by hand, so that no fake depends on the speed of the machine.
 * A fake calls `wait()`; the test awaits `reached` and calls `release()`.
 */
export interface Gate {
  /** Settles when a fake has arrived at the gate. */
  readonly reached: Promise<void>;
  release(): void;
  wait(): Promise<void>;
}

export function createGate(): Gate {
  const arrived = Promise.withResolvers<undefined>();
  const released = Promise.withResolvers<undefined>();
  return {
    reached: arrived.promise,
    release: () => {
      released.resolve(undefined);
    },
    wait: () => {
      arrived.resolve(undefined);
      return released.promise;
    },
  };
}
