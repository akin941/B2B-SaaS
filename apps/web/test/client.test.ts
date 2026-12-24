import { SessionView } from '@aibos/contracts';
import { describe, expect, it } from 'vitest';
import { ApiError, createApiClient, NetworkError, SchemaError } from '../src/api/client.ts';
import { createApi } from '../src/api/endpoints.ts';
import { FIRST, REQUEST_ID, view } from './support.ts';

interface Sent {
  readonly url: string;
  readonly init: RequestInit;
}

function answering(status: number, body: string, headers: Record<string, string> = {}) {
  const sent: Sent[] = [];
  const api = createApi(
    createApiClient({
      baseUrl: '/api/v1',
      fetch: (url, init = {}) => {
        sent.push({ url: url as string, init });
        return Promise.resolve(new Response(body, { status, headers }));
      },
    }),
  );
  return { api, sent };
}

const error = (code: string, params?: object) =>
  JSON.stringify({ error: { code, ...(params && { params }), requestId: REQUEST_ID } });

const failure = async (status: number, body: string, headers?: Record<string, string>) => {
  try {
    await answering(status, body, headers).api.readSession();
  } catch (thrown) {
    return thrown;
  }
  throw new Error('it did not fail');
};

describe('the API client', () => {
  it('sends JSON to the same origin and reads the answer by the contract', async () => {
    const { api, sent } = answering(200, JSON.stringify(view(FIRST)));
    await expect(api.selectTenant({ membershipId: FIRST })).resolves.toEqual(
      SessionView.parse(view(FIRST)),
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe('/api/v1/session/active-tenant');
    expect(sent[0]?.init).toMatchObject({
      method: 'PUT',
      credentials: 'same-origin',
      redirect: 'error',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ membershipId: FIRST }),
    });
  });

  it('maps an error body to ApiError', async () => {
    const thrown = await failure(429, error('RATE_LIMITED', { limit: 30 }), {
      'retry-after': '17',
    });
    expect(thrown).toBeInstanceOf(ApiError);
    expect(thrown).toMatchObject({
      code: 'RATE_LIMITED',
      params: { limit: 30 },
      requestId: REQUEST_ID,
      status: 429,
      retryAfterSeconds: 17,
    });
  });

  it('keeps the request id of a code that this build does not know', async () => {
    await expect(failure(418, error('TEAPOT'))).resolves.toMatchObject({
      code: 'TEAPOT',
      requestId: REQUEST_ID,
    });
  });

  it.each([
    ['an answer that is not the contract', 200, '{"person":1}'],
    ['an answer that is no JSON', 200, '<html></html>'],
    ['an error without an error body', 404, '{"message":"no"}'],
    ['a server error that is no JSON', 500, 'oops'],
  ])('calls %s a schema failure', async (_, status, body) => {
    await expect(failure(status, body)).resolves.toBeInstanceOf(SchemaError);
  });

  it.each([502, 503, 504])('calls a gateway answer %i without a body no answer', async (status) => {
    await expect(failure(status, '')).resolves.toBeInstanceOf(NetworkError);
  });

  it('calls a refused connection no answer, and sends a write once', async () => {
    let calls = 0;
    const api = createApi(
      createApiClient({
        baseUrl: '/api/v1',
        fetch: () => {
          calls += 1;
          return Promise.reject(new TypeError('fetch failed'));
        },
      }),
    );
    await expect(api.signOut()).rejects.toBeInstanceOf(NetworkError);
    expect(calls).toBe(1);
  });

  it('gives up after its time limit', async () => {
    const api = createApi(
      createApiClient({
        baseUrl: '/api/v1',
        timeoutMs: 1,
        fetch: (_, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('aborted'));
            });
          }),
      }),
    );
    await expect(api.readTenant()).rejects.toBeInstanceOf(NetworkError);
  });
});
