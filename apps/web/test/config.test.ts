import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';

const serving = (body: string, status = 200) =>
  loadConfig(() => Promise.resolve(new Response(body, { status })));

describe('/config.json', () => {
  it('is read', async () => {
    await expect(serving('{"apiBaseUrl":"/api/v1","defaultLocale":"en"}')).resolves.toEqual({
      ok: true,
      config: { apiBaseUrl: '/api/v1', defaultLocale: 'en' },
    });
  });

  it('is missing where it cannot be had', async () => {
    await expect(serving('', 404)).resolves.toEqual({ ok: false, reason: 'missing' });
    await expect(loadConfig(() => Promise.reject(new Error('offline')))).resolves.toEqual({
      ok: false,
      reason: 'missing',
    });
  });

  it.each([
    ['not JSON', '<!doctype html>'],
    ['without a locale', '{"apiBaseUrl":"/api/v1"}'],
    ['of another locale', '{"apiBaseUrl":"/api/v1","defaultLocale":"de"}'],
    ['with a key that nobody reads', '{"apiBaseUrl":"/a","defaultLocale":"tr","x":1}'],
    ['with another origin', '{"apiBaseUrl":"https://api.example/v1","defaultLocale":"tr"}'],
    ['with a protocol-relative address', '{"apiBaseUrl":"//api.example","defaultLocale":"tr"}'],
    ['with an empty address', '{"apiBaseUrl":"","defaultLocale":"tr"}'],
  ])('is invalid %s', async (_, body) => {
    await expect(serving(body)).resolves.toEqual({ ok: false, reason: 'invalid' });
  });
});
