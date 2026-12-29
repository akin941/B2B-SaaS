// The relay by itself, without the Agent SDK: what it does when its asker leaves, and with bodies
// that are no request.
import { mkdtempSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startRelay, type RelayEvents } from '../src/relay.ts';

let closers: (() => unknown)[];
beforeEach(() => {
  closers = [];
});
afterEach(async () => {
  for (const close of closers.reverse()) await close();
});

/** A provider that begins an answer and does not end it, and a relay before it. */
async function setUp() {
  const seen: string[] = [];
  const provider = createServer((incoming, response) => {
    incoming.resume();
    seen.push('asked');
    response.writeHead(200, { 'content-type': 'text/event-stream' }).write('data: {}\n\n');
    response.once('close', () => seen.push('left'));
  });
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
  const { port } = provider.address() as AddressInfo;
  const events: RelayEvents = {
    request: () => Promise.resolve({}),
    refused: (what) => seen.push(`refused: ${what}`),
    failed: () => seen.push('failed'),
    answer: () => undefined,
    text: () => undefined,
    call: () => undefined,
    ended: (_, whole) => seen.push(whole ? 'whole' : 'cut'),
  };
  const socket = join(mkdtempSync(join(tmpdir(), 'aibos-relay-')), 'model.sock');
  const stop = new AbortController();
  const relay = await startRelay({
    socket,
    url: `http://127.0.0.1:${String(port)}/v1/messages`,
    apiKey: 'x',
    fetch,
    signal: stop.signal,
    events,
  });
  closers.push(
    () => {
      provider.closeAllConnections();
      provider.close();
    },
    async () => {
      stop.abort();
      await relay.close();
    },
  );
  const ask = (body: unknown) => {
    const out = request({ socketPath: socket, path: '/v1/messages', method: 'POST' });
    const status = new Promise<number>((resolve) => {
      out.once('response', (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      out.on('error', () => undefined);
    });
    out.end(typeof body === 'string' ? body : JSON.stringify(body));
    return { status, leave: () => out.destroy() };
  };
  return { seen, ask };
}

const ASKED = { stream: true, messages: [], tools: [] };
const until = async (holds: () => boolean) => {
  for (let tries = 0; tries < 200 && !holds(); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

describe('the relay, without the Agent SDK', () => {
  it('drops the request to the provider when the runtime leaves, and takes the next', async () => {
    const { seen, ask } = await setUp();
    const first = ask(ASKED);
    expect(await first.status).toBe(200);
    first.leave();
    const second = ask(ASKED);
    expect(await second.status).toBe(200);
    await until(() => seen.length >= 4);
    expect(seen).toEqual(expect.arrayContaining(['asked', 'cut', 'left', 'asked']));
    expect(seen.filter((one) => one === 'asked')).toHaveLength(2);
  });

  it.each<[string, unknown]>([
    ['tools that are no list', { ...ASKED, tools: { 0: { name: 'web_search' }, length: 1 } }],
    ['no tools at all', { stream: true, messages: [] }],
    ['messages that are none', { ...ASKED, messages: ['words'] }],
    ['no stream', { ...ASKED, stream: false }],
    ['a list', []],
  ])('refuses %s', async (_, body) => {
    const { seen, ask } = await setUp();
    expect(await ask(body).status).toBe(403);
    expect(seen).toEqual(['refused: not a streamed Messages request']);
  });
});
