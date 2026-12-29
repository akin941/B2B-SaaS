import { AppError } from '@aibos/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthBusyError, withHashSlot } from '../src/hash-slots.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const LIMITS = { maxParallelHashes: 2, hashWaitMs: 1000 };

function jobs(count: number, limits = LIMITS) {
  const started: number[] = [];
  const all = Array.from({ length: count }, (_, index) => {
    const { promise, resolve, reject } = Promise.withResolvers<number>();
    const done = withHashSlot(limits, () => {
      started.push(index);
      return promise;
    });
    // Looked at later; until then it must not count as unhandled.
    done.catch(() => undefined);
    return {
      done,
      finish: () => {
        resolve(index);
      },
      fail: () => {
        reject(new Error('work'));
      },
    };
  });
  return { started, all };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

it('lets no more run at once than it is told, and the others in their order', async () => {
  const { started, all } = jobs(5);
  await settle();
  expect(started).toEqual([0, 1]);
  all[1]?.finish();
  await settle();
  expect(started).toEqual([0, 1, 2]);
  // A failure frees the slot like anything else.
  all[0]?.fail();
  await expect(all[0]?.done).rejects.toThrow('work');
  await settle();
  expect(started).toEqual([0, 1, 2, 3]);
  for (const job of all.slice(2)) job.finish();
  await settle();
  for (const job of all.slice(2)) job.finish();
  expect(await Promise.all(all.slice(1).map((job) => job.done))).toEqual([1, 2, 3, 4]);
});

it('sends away whoever has waited too long, with an error of its own, and then goes on', async () => {
  const { started, all } = jobs(3);
  await vi.advanceTimersByTimeAsync(999);
  expect(started).toEqual([0, 1]);
  await vi.advanceTimersByTimeAsync(1);
  const error: unknown = await all[2]?.done.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(AuthBusyError);
  expect(error).toBeInstanceOf(AppError);
  expect(error).toMatchObject({ code: 'UNAVAILABLE' });
  for (const job of all) job.finish();
  await settle();
  expect(started).toEqual([0, 1]);
  // Both slots are free again.
  const next = jobs(3);
  await settle();
  expect(next.started).toEqual([0, 1]);
  for (const job of next.all) job.finish();
  await Promise.all(next.all.map((job) => job.done));
});

it('counts for the whole process, not for one caller', async () => {
  const [one, other] = [jobs(2), jobs(1, { ...LIMITS })];
  await settle();
  expect([one.started, other.started]).toEqual([[0, 1], []]);
  for (const job of [...one.all, ...other.all]) job.finish();
  expect(await other.all[0]?.done).toBe(0);
});
