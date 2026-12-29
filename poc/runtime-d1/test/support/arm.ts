// Arm D1 for the driver of poc/common.
import type { Arm } from '@aibos/poc-common/driving';
import { createD1Runtime } from '../../src/index.ts';
import { createFlawedRuntime, type Flaws } from '../../src/runtime.ts';

/** `flaws`: an adapter broken on purpose. */
export const d1Arm = (flaws?: Flaws): Arm => ({
  names: {
    toScript: (wire) => wire.replaceAll('__', '.'),
    toWire: (script) => script.replaceAll('.', '__'),
  },
  runtime: (options) => ({
    runtime: flaws === undefined ? createD1Runtime(options) : createFlawedRuntime(options, flaws),
  }),
});
