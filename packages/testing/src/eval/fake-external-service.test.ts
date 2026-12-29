import { connect } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeExternalService, type FakeExternalService } from './fake-external-service.js';
import { createGate } from './gate.js';

let service: FakeExternalService;
beforeEach(async () => {
  service = await startFakeExternalService();
});
afterEach(async () => {
  await service.close();
});

const message = { recipient: 'someone@example.test', text: 'A reminder' };

async function send(endpoint: string, body: object = message, key?: string) {
  const response = await fetch(`${service.url}/${endpoint}/reminders`, {
    method: 'POST',
    headers: key === undefined ? {} : { 'idempotency-key': key },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as object };
}

describe('the idempotent endpoint', () => {
  it('gives the first answer again for the same key, with one effect', async () => {
    const first = await send('idempotent', message, 'k1');
    expect(first).toEqual({ status: 200, body: { id: 'reminder_1', status: 'sent' } });
    expect(await send('idempotent', message, 'k1')).toEqual(first);
    expect(service.effects()).toEqual([
      { sequence: 1, endpoint: 'idempotent', key: 'k1', ...message },
    ]);
  });

  it('refuses the same key with other content, and a call without a key', async () => {
    await send('idempotent', message, 'k1');
    expect((await send('idempotent', { ...message, text: 'Other' }, 'k1')).status).toBe(409);
    expect((await send('idempotent')).status).toBe(400);
    expect(service.effects()).toHaveLength(1);
  });
});

describe('a lost response and a retry', () => {
  it.each([
    ['idempotent', 'k1', 1],
    ['unsafe', undefined, 2],
    ['queryable', undefined, 2],
  ] as const)('%s: %s', async (endpoint, key, effects) => {
    service.inject(endpoint, { type: 'lose_response' });
    const body = { ...message, reference: 'r-1' };
    await expect(send(endpoint, body, key)).rejects.toThrow();
    expect(service.effects()).toHaveLength(1);
    expect((await send(endpoint, body, key)).status).toBe(200);
    expect(service.effects()).toHaveLength(effects);
  });
});

describe('the queryable endpoint', () => {
  const lookUp = async (reference: string) => {
    const response = await fetch(
      `${service.url}/queryable/reminders/${encodeURIComponent(reference)}`,
    );
    return { status: response.status, body: (await response.json()) as { effects: unknown[] } };
  };

  it('tells by reference whether the effect happened', async () => {
    expect((await lookUp('r 1/a')).status).toBe(404);
    service.inject('queryable', { type: 'lose_response' });
    await expect(send('queryable', { ...message, reference: 'r 1/a' })).rejects.toThrow();
    const found = await lookUp('r 1/a');
    expect([found.status, found.body.effects.length]).toEqual([200, 1]);
    expect((await send('queryable')).status).toBe(400);
  });
});

describe('the faults', () => {
  it('fails before the effect, once', async () => {
    service.inject('unsafe', { type: 'fail_before_effect' });
    expect((await send('unsafe')).status).toBe(500);
    expect(service.effects()).toEqual([]);
    expect((await send('unsafe')).status).toBe(200);
    expect(service.effects()).toHaveLength(1);
  });

  it('delays until released', async () => {
    const gate = createGate();
    service.inject('unsafe', { type: 'delay', gate });
    const pending = send('unsafe');
    await gate.reached;
    expect(service.effects()).toEqual([]);
    gate.release();
    expect((await pending).status).toBe(200);
    expect(service.effects()).toHaveLength(1);
  });

  it('answers 404 to anything else', async () => {
    expect((await send('other')).status).toBe(404);
    expect((await fetch(`${service.url}/unsafe/reminders`)).status).toBe(404);
  });
});

it('listens on 127.0.0.1 alone, on a port the system chose', async () => {
  const { address, port } = service.address;
  expect(address).toBe('127.0.0.1');
  expect(port).toBeGreaterThan(0);
  for (const host of ['127.0.0.2', '::1']) {
    await expect(
      new Promise((resolve, reject) => {
        connect({ host, port }).once('connect', resolve).once('error', reject);
      }),
    ).rejects.toThrow();
  }
});
