import { connect } from 'node:net';
import { connect as connectTls } from 'node:tls';
import { describe, expect, it } from 'vitest';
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
