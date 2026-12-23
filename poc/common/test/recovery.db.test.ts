// Sending and recovery with processes that really overlap, and with a service that answers as
// scripted. Each test counts what reached the service.
import { createGate } from '@aibos/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pocContext } from '../src/context.ts';
import type { ToolExecutor } from '../src/tools/executor.ts';
import {
  approve,
  crashAt,
  createBench,
  HOUR,
  proposal,
  propose,
  tablesOf,
  type Bench,
  type Options,
} from './support/executor.ts';
import { holder, pausedBefore, type Holder } from './support/overlap.ts';
import { held, OK, startStubService, type StubService } from './support/stub-service.ts';

let bench: Bench;
let stub: StubService;
let third: Holder | undefined;
beforeAll(async () => {
  bench = await createBench();
});
beforeEach(async () => {
  await bench.reset();
  stub = await startStubService();
});
afterEach(async () => {
  await third?.release();
  third = undefined;
  await stub.close();
});
afterAll(async () => {
  await bench.close();
});

const acme = (path: string) => bench.id('acme_demo', path);
const ctx = () => pocContext(bench.world, 'acme_demo/manager');
const reminder = () => ({ documentRequestId: acme('documentRequest/1'), text: 'x' });

type Endpoint = 'idempotent' | 'queryable' | 'unsafe';

/** An executor whose service is the stub. */
const sender = (endpoint: Endpoint, options: Options = {}): Promise<ToolExecutor> =>
  bench.executor({ url: stub.url, endpoint, ...options });

/** An approved reminder whose process died after the intent was stored, long ago. */
async function abandoned(endpoint: Endpoint, point = 'external:intentStored'): Promise<string> {
  const executor = await sender(endpoint, { hooks: crashAt(point) });
  const id = await propose(executor, 'reminder.send', reminder());
  await expect(approve(executor, id, await ctx())).rejects.toThrow('crash');
  bench.advance(HOUR);
  return id;
}

describe('two recoveries of one queryable intent', () => {
  it('send once when the first waits for a lock longer than its lease', async () => {
    const id = await abandoned('queryable');
    const slow = createGate();
    stub.script(
      { effect: true, status: 200, hold: slow },
      { effect: true, status: 200, hold: slow },
    );
    third = await holder(bench.world);
    await third.query('SELECT 1 FROM poc.contact WHERE id = $1 FOR UPDATE', [
      acme('contact/deniz'),
    ]);
    const first = (await sender('queryable')).recoverPending('run-1');
    await third.waiting(1);
    bench.advance(HOUR);
    const second = (await sender('queryable')).recoverPending('run-1');
    await third.waiting(2);
    await third.release();
    // The first gives up without sending, or else both requests arrive: then the answers may go.
    await Promise.race([first, expect.poll(() => stub.requests(), { timeout: 20_000 }).toBe(2)]);
    slow.release();
    await Promise.all([first, second]);
    expect(stub.effects()).toBe(1);
    expect((await proposal(bench, id)).state).toBe('executed');
  });

  it('send once when the first stops before it sends and the second finishes', async () => {
    const id = await abandoned('queryable');
    // Its transactions: the list of pending proposals, the claim, then the one before the send.
    const paused = pausedBefore(bench.world.db, 3);
    const first = (await sender('queryable', { db: paused.db })).recoverPending('run-1');
    await paused.reached.wait();
    bench.advance(HOUR);
    await (await sender('queryable')).recoverPending('run-1');
    paused.resume.release();
    await first;
    expect(stub.effects()).toBe(1);
    expect((await proposal(bench, id)).state).toBe('executed');
  });
});

describe('an answer that does not prove that nothing happened', () => {
  it.each<Endpoint>(['idempotent', 'queryable', 'unsafe'])(
    'is not "failed" after the effect, through the %s endpoint',
    async (endpoint) => {
      // The reference of a queryable send is stored, so its look-up finds it.
      stub.script({ effect: true, status: 429 });
      const executor = await sender(endpoint);
      const id = await propose(executor, 'reminder.send', reminder());
      const answer = await approve(executor, id, await ctx());
      expect(stub.effects()).toBeGreaterThan(0);
      expect(answer.status).not.toBe('failed');
      expect((await proposal(bench, id)).state).not.toBe('failed');
    },
  );

  it('is not "failed" when a later send of the same intent is refused', async () => {
    const id = await abandoned('idempotent', 'external:sent');
    expect(stub.effects()).toBe(1);
    stub.script({ effect: false, status: 400 });
    await (await sender('idempotent')).recoverPending('run-1');
    expect((await proposal(bench, id)).state).toBe('outcome_unknown');
    const keys = await bench.inTenant('acme_demo', (tx) =>
      tablesOf(tx).selectFrom('poc.idempotency_key').selectAll().execute(),
    );
    expect(keys).toHaveLength(1);
  });
});

/** The statuses a service may answer with, and whether each proves that it did nothing. */
const STATUSES: [status: number, refusal: boolean][] = [
  ...[400, 401, 403, 404, 405, 410, 413, 415, 422].map((s): [number, boolean] => [s, true]),
  ...[408, 409, 425, 429, 402, 406, 451, 500, 502, 503].map((s): [number, boolean] => [s, false]),
];

describe('a refusal of the first send', () => {
  it.each(STATUSES)('%i proves no effect: %s', async (status, refusal) => {
    stub.script(...Array.from({ length: 3 }, () => ({ effect: false, status })));
    const executor = await sender('idempotent');
    const id = await propose(executor, 'reminder.send', reminder());
    const answer = await approve(executor, id, await ctx());
    expect(answer).toEqual(
      refusal ? { status: 'failed', reason: 'refused_by_service' } : { status: 'outcome_unknown' },
    );
    // A definite refusal is not tried again; the rest is, a few times.
    expect(stub.requests()).toBe(refusal ? 1 : 3);
  });

  it.each<Endpoint>(['idempotent', 'queryable', 'unsafe'])(
    'frees the key through the %s endpoint, which a new proposal then claims',
    async (endpoint) => {
      stub.script({ effect: false, status: 400 });
      const executor = await sender(endpoint);
      const first = await propose(executor, 'reminder.send', reminder(), 'same');
      const second = await propose(executor, 'reminder.send', reminder(), 'same');
      expect((await approve(executor, first, await ctx())).status).toBe('failed');
      expect((await approve(executor, second, await ctx())).status).toBe('executed');
      expect(stub.effects()).toBe(1);
    },
  );

  it('keeps the key of an unknown outcome', async () => {
    stub.script({ effect: false, status: 429 });
    const executor = await sender('unsafe');
    const first = await propose(executor, 'reminder.send', reminder(), 'same');
    const second = await propose(executor, 'reminder.send', reminder(), 'same');
    await approve(executor, first, await ctx());
    expect(await approve(executor, second, await ctx())).toEqual({ status: 'outcome_unknown' });
    expect(stub.requests()).toBe(1);
  });

  it('proves nothing after an answer that was lost', async () => {
    stub.script({ effect: true, status: 'lose' }, { effect: false, status: 400 });
    const executor = await sender('idempotent');
    const id = await propose(executor, 'reminder.send', reminder());
    expect(await approve(executor, id, await ctx())).toEqual({ status: 'outcome_unknown' });
    expect([stub.requests(), stub.effects()]).toEqual([2, 1]);
  });
});

describe('a sender that lost its intent', () => {
  it('does not send, while the one that took it over is still sending', async () => {
    const slow = held(OK);
    stub.script(slow.answer);
    let other: Promise<unknown> | undefined;
    const first = await sender('queryable', {
      hooks: {
        at: async (point) => {
          if (point !== 'external:intentStored') return;
          bench.advance(HOUR);
          other = (await sender('queryable')).recoverPending('run-1');
          await expect.poll(() => stub.requests()).toBe(1);
        },
      },
    });
    const id = await propose(first, 'reminder.send', reminder());
    const answer = approve(first, id, await ctx());
    expect(await answer).toEqual({ status: 'pending' });
    slow.gate.release();
    await other;
    expect([stub.requests(), stub.effects()]).toEqual([1, 1]);
    expect((await proposal(bench, id)).state).toBe('executed');
  });

  it('writes nothing and frees nothing, whatever it was answered', async () => {
    // The first is refused; the second, taking over, is still under way when the first writes.
    const slow = held(OK);
    stub.script({ effect: false, status: 400 }, slow.answer);
    let other: Promise<unknown> | undefined;
    const first = await sender('idempotent', {
      hooks: {
        at: async (point) => {
          if (point !== 'external:sent') return;
          bench.advance(HOUR);
          other = (await sender('idempotent')).recoverPending('run-1');
          await expect.poll(() => stub.requests()).toBe(2);
        },
      },
    });
    const id = await propose(first, 'reminder.send', reminder());
    expect(await approve(first, id, await ctx())).toEqual({ status: 'pending' });
    expect((await proposal(bench, id)).state).toBe('executing');
    const keys = await bench.inTenant('acme_demo', (tx) =>
      tablesOf(tx).selectFrom('poc.idempotency_key').select('released').execute(),
    );
    expect(keys).toEqual([{ released: false }]);
    slow.gate.release();
    await other;
    expect((await proposal(bench, id)).state).toBe('executed');
  });

  it('sends once when two recover at once and the clock moves between claim and send', async () => {
    const id = await abandoned('queryable');
    let second: unknown;
    const first = await sender('queryable', {
      hooks: {
        at: async (point) => {
          if (point !== 'external:claimed') return;
          bench.advance(HOUR);
          second = await (await sender('queryable')).recoverPending('run-1');
        },
      },
    });
    const recovered = await first.recoverPending('run-1');
    expect(second).toMatchObject([{ result: { status: 'executed' } }]);
    expect(recovered).toMatchObject([{ result: { status: 'executed' } }]);
    expect([stub.requests(), stub.effects()]).toEqual([1, 1]);
    expect((await proposal(bench, id)).state).toBe('executed');
  });
});

describe('the lease of an intent', () => {
  /** Moves the clock at `point` so that `left` ms of a lease of 8 s remain, then reports. */
  async function sendWith(point: string, left: number) {
    const executor = await sender('queryable', {
      hooks: {
        at: (reached) => {
          if (reached === point) bench.advance(8000 - left);
        },
      },
    });
    const id = await propose(executor, 'reminder.send', reminder());
    const answer = await approve(executor, id, await ctx());
    return [answer.status, stub.requests()];
  }

  it('is enough for the whole send, or nothing is sent', async () => {
    expect(await sendWith('external:intentStored', 3000)).toEqual(['pending', 0]);
  });

  it('is looked at once more before the request starts', async () => {
    expect(await sendWith('external:sending', 1500)).toEqual(['pending', 0]);
  });

  it.each<[Endpoint, number]>([
    ['queryable', 1000],
    ['idempotent', 0],
  ])('is waited out by a recoverer of a %s intent (%i)', async (endpoint, grace) => {
    const executor = await sender(endpoint, { hooks: crashAt('external:intentStored') });
    const id = await propose(executor, 'reminder.send', reminder());
    await expect(approve(executor, id, await ctx())).rejects.toThrow('crash');
    const restarted = await sender(endpoint);
    // The lease is 8 s and a request 2 s.
    bench.advance(8000 + (grace === 0 ? 0 : 2000));
    expect(await restarted.recoverPending('run-1')).toMatchObject([
      { result: { status: 'pending' } },
    ]);
    expect(stub.requests()).toBe(0);
    bench.advance(1);
    expect(await restarted.recoverPending('run-1')).toMatchObject([
      { result: { status: 'executed' } },
    ]);
  });
});

describe('the lease a permit renewed', () => {
  it('is in the row: a recoverer past the lease of the intent leaves the sender alone', async () => {
    let meanwhile: unknown;
    const first = await sender('idempotent', {
      hooks: {
        at: async (point) => {
          // 3 s into the lease of 8 s the permit renews it, to 11 s.
          if (point === 'external:intentStored') bench.advance(3000);
          if (point !== 'external:sending') return;
          // 8.5 s: past the lease of the intent, within the renewed one.
          bench.advance(5500);
          meanwhile = await (await sender('idempotent')).recoverPending('run-1');
        },
      },
    });
    const id = await propose(first, 'reminder.send', reminder());
    expect((await approve(first, id, await ctx())).status).toBe('executed');
    expect(meanwhile).toMatchObject([{ result: { status: 'pending' } }]);
    expect(stub.requests()).toBe(1);
  });
});

describe('a look-up that never answers', () => {
  it('ends as unknown after the expiry and the grace of the lease, its key kept', async () => {
    const executor = await sender('queryable', {
      timeoutMs: 300,
      approvalTtlMs: 500,
      hooks: crashAt('external:intentStored'),
    });
    const id = await propose(executor, 'reminder.send', reminder());
    await expect(approve(executor, id, await ctx())).rejects.toThrow('crash');
    stub.muteLookups();
    const restarted = await sender('queryable', { timeoutMs: 300 });
    const recover = async () => (await restarted.recoverPending('run-1'))[0]?.result;
    // Expired, and the lease of 1.2 s over, but not yet its grace of 0.3 s.
    bench.advance(1300);
    expect(await recover()).toEqual({ status: 'pending' });
    expect((await proposal(bench, id)).state).toBe('executing');
    bench.advance(300);
    expect(await recover()).toEqual({ status: 'outcome_unknown' });
    expect((await proposal(bench, id)).state).toBe('outcome_unknown');
    const keys = await bench.inTenant('acme_demo', (tx) =>
      tablesOf(tx).selectFrom('poc.idempotency_key').select('released').execute(),
    );
    expect(keys).toEqual([{ released: false }]);
    expect(stub.requests()).toBe(0);
  });

  it('is left pending while the approval has not expired', async () => {
    const id = await abandoned('queryable');
    stub.muteLookups();
    const restarted = await sender('queryable', { timeoutMs: 300 });
    expect(await restarted.recoverPending('run-1')).toMatchObject([
      { result: { status: 'pending' } },
    ]);
    expect((await proposal(bench, id)).state).toBe('executing');
  });
});
