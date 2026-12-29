import dns, { lookup as namedLookup, resolve4 } from 'node:dns';
import { lookup as namedPromiseLookup } from 'node:dns/promises';
import { createServer, get, Agent } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { connect as connectTls } from 'node:tls';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertNoProviderEgress, isProviderHost, ProviderEgressError } from './provider-egress.js';

/** Resolves no name: should the guard let an attempt through, still no packet leaves. */
function stubLookup() {
  const asked: string[] = [];
  const lookup = (
    host: string,
    _options: unknown,
    callback: (error: Error, address: string, family: number) => void,
  ) => {
    asked.push(host);
    callback(new Error('not resolved'), '', 4);
  };
  return { asked, lookup };
}

const failureOf = (socket: NodeJS.EventEmitter) =>
  new Promise<unknown>((resolve) => {
    socket.once('error', resolve);
    socket.once('connect', () => {
      resolve('connected');
    });
  });

const PROVIDERS = [
  'api.anthropic.com',
  'API.Anthropic.com.',
  'api.openai.com',
  'openrouter.ai',
  'generativelanguage.googleapis.com',
  'europe-west1-aiplatform.googleapis.com',
  'bedrock-runtime.eu-central-1.amazonaws.com',
  'api.mistral.ai',
];

describe('assertNoProviderEgress', () => {
  it.each(PROVIDERS)('stops a connection to %s before its name is looked up', async (host) => {
    const { asked, lookup } = stubLookup();
    const guard = assertNoProviderEgress();
    const failures = [
      await failureOf(connect({ host, port: 443, lookup })),
      await failureOf(connectTls({ host, port: 443, lookup })),
    ];
    for (const failure of failures) expect(failure).toBeInstanceOf(ProviderEgressError);
    expect(asked).toEqual([]);
    expect(guard.connections()).toEqual([host, host]);
    // The failures were caught above; the guard still reports them.
    expect(() => {
      guard.release();
    }).toThrow(ProviderEgressError);
  });

  it('stops a fetch', async () => {
    const guard = assertNoProviderEgress({ extraHosts: ['provider.invalid'] });
    const failure = await fetch('https://provider.invalid/v1/messages').catch(
      (error: unknown) => (error as Error).cause,
    );
    expect(failure).toBeInstanceOf(ProviderEgressError);
    expect(() => {
      guard.release();
    }).toThrow('provider.invalid');
  });

  it('lets another connection through, and says where it went', async () => {
    const { asked, lookup } = stubLookup();
    const guard = assertNoProviderEgress();
    const failure = await failureOf(connect({ host: 'database.invalid', port: 5432, lookup }));
    expect(failure).toMatchObject({ message: 'not resolved' });
    expect(asked).toEqual(['database.invalid']);
    expect(guard.connections()).toEqual(['database.invalid']);
    guard.release();
  });

  it('is gone after release', async () => {
    const { asked, lookup } = stubLookup();
    assertNoProviderEgress().release();
    await failureOf(connect({ host: 'api.anthropic.com', port: 443, lookup }));
    expect(asked).toEqual(['api.anthropic.com']);
  });

  it('says so when it is released a second time', () => {
    const guard = assertNoProviderEgress();
    guard.release();
    expect(() => {
      guard.release();
    }).toThrow('already released');
  });

  it('is released in reverse order', () => {
    const first = assertNoProviderEgress();
    const second = assertNoProviderEgress();
    expect(() => {
      first.release();
    }).toThrow('reverse order');
    second.release();
    first.release();
  });

  it('knows a provider by host, not by a piece of its name', () => {
    for (const host of PROVIDERS) expect(isProviderHost(host)).toBe(true);
    for (const host of [
      '127.0.0.1',
      'localhost',
      'notanthropic.com',
      'anthropic.com.example.test',
      's3.eu-central-1.amazonaws.com',
      'storage.googleapis.com',
    ]) {
      expect(isProviderHost(host)).toBe(false);
    }
  });
});

describe('connections opened before the guard', () => {
  let url: string;
  let hits = 0;
  const server = createServer((_request, response) => {
    hits += 1;
    response.end('ok');
  });
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  // The loopback server stands for a provider; an idle connection needs a turn to be pooled.
  const guarded = () => assertNoProviderEgress({ extraHosts: ['127.0.0.1'] });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('a pooled fetch connection carries no request past the guard', async () => {
    await (await fetch(url)).text();
    await settle();
    const before = hits;
    const guard = guarded();
    const failure = await fetch(url).then(
      () => 'answered',
      (error: unknown) => (error as Error).cause,
    );
    expect(failure).toBeInstanceOf(ProviderEgressError);
    expect(hits).toBe(before);
    expect(() => {
      guard.release();
    }).toThrow(ProviderEgressError);
    // The dispatcher of before is back.
    expect((await fetch(url)).status).toBe(200);
  });

  const request = (agent?: Agent) =>
    new Promise<unknown>((resolve) => {
      get(url, agent === undefined ? {} : { agent }, (response) => {
        response.resume().once('end', () => {
          resolve('answered');
        });
      }).once('error', resolve);
    });

  it.each([
    ['the global agent', undefined],
    ['an agent of the caller', new Agent({ keepAlive: true })],
  ])('nor does a kept-alive http connection of %s', async (_title, agent) => {
    expect(await request(agent)).toBe('answered');
    await settle();
    const before = hits;
    const guard = guarded();
    expect(await request(agent)).toBeInstanceOf(ProviderEgressError);
    await settle();
    expect(hits).toBe(before);
    expect(() => {
      guard.release();
    }).toThrow('127.0.0.1');
    agent?.destroy();
  });
});

describe('a DNS lookup of a provider host', () => {
  // `.invalid` resolves to nothing, should the guard let a query through.
  const extraHosts = ['provider.invalid'];

  it.each<[string, () => Promise<unknown>]>([
    [
      'dns.lookup',
      () =>
        new Promise((resolve) => {
          dns.lookup('provider.invalid', resolve);
        }),
    ],
    [
      'dns.promises.lookup',
      () => dns.promises.lookup('provider.invalid').catch((error: unknown) => error),
    ],
  ])('by %s is stopped and fails the test', async (_title, look) => {
    const guard = assertNoProviderEgress({ extraHosts });
    expect(await look()).toBeInstanceOf(ProviderEgressError);
    expect(() => {
      guard.release();
    }).toThrow('provider.invalid');
  });

  it('by a binding taken before the guard is still seen when it resolves', async () => {
    // `localhost` stands for a provider: it resolves with no packet leaving.
    const guard = assertNoProviderEgress({ extraHosts: ['localhost'] });
    await new Promise((resolve) => {
      namedLookup('localhost', resolve);
    });
    expect(() => {
      guard.release();
    }).toThrow('localhost');
  });

  // Routes the guard cannot stop. Each query fails, as `.invalid` does, and is still counted.
  it.each<[string, () => Promise<unknown>]>([
    [
      'a lookup imported by name from node:dns/promises',
      () => namedPromiseLookup('provider.invalid'),
    ],
    [
      'a lookup of node:dns imported after the guard',
      async () => {
        const later = await import('node:dns');
        return new Promise((resolve) => {
          later.lookup('provider.invalid', resolve);
        });
      },
    ],
    [
      'resolve4 imported by name',
      () =>
        new Promise((resolve) => {
          resolve4('provider.invalid', resolve);
        }),
    ],
    ['a resolver of its own', () => new dns.promises.Resolver().resolve4('provider.invalid')],
  ])('by %s fails the test', async (_title, look) => {
    const guard = assertNoProviderEgress({ extraHosts });
    await look().catch(() => undefined);
    expect(() => {
      guard.release();
    }).toThrow('provider.invalid');
  });

  it('that has not returned at release() fails the test', async () => {
    const guard = assertNoProviderEgress({ extraHosts });
    const pending = namedPromiseLookup('provider.invalid').catch(() => undefined);
    expect(() => {
      guard.release();
    }).toThrow('provider.invalid');
    await pending;
  });

  it('lets another name through', async () => {
    const guard = assertNoProviderEgress();
    await expect(dns.promises.lookup('localhost')).resolves.toHaveProperty('address');
    guard.release();
  });
});
