import { describe, expect, it } from 'vitest';
import { redirectFor, safeRedirect } from '../src/routes/redirect.ts';
import type { Session } from '../src/state/store.ts';
import { FIRST, view } from './support.ts';

describe('the redirect target', () => {
  it.each(['/', '/reports', '/reports?month=2#top', '/a%20b'])('keeps the path %s', (path) => {
    expect(safeRedirect(path)).toBe(path);
  });

  it.each<unknown>([
    'https://evil.example/',
    '//evil.example',
    '///evil.example',
    '/\\evil.example',
    '\\/evil.example',
    '/\t/evil.example',
    '/\n//evil.example',
    '/.//evil.example',
    '/a/..//evil.example',
    '/%2e%2e//evil.example',
    'javascript:alert(1)',
    'data:text/html,x',
    'reports',
    '/%zz',
    '/%',
    '/a/%E0%A4%A',
    '/reports?month=%zz',
    '',
    '/sign-in',
    '/sign-in?redirect=%2F',
    undefined,
    null,
    7,
    ['/reports'],
  ])('ignores %j', (target) => {
    expect(safeRedirect(target)).toBeUndefined();
  });
});

const anonymous = (why: 'none' | 'left' | 'expired'): Session => ({ kind: 'anonymous', why });
const signedIn = (active: typeof FIRST | null): Session => ({
  kind: 'signed-in',
  view: view(active),
  epoch: 1,
});

describe('where a person belongs', () => {
  it('sends nobody to the sign-in page and remembers the path', () => {
    expect(redirectFor(anonymous('none'), '/reports', undefined)).toBe(
      '/sign-in?redirect=%2Freports',
    );
    expect(redirectFor(anonymous('expired'), '/', undefined)).toBe('/sign-in');
    expect(redirectFor(anonymous('none'), '/sign-in', undefined)).toBeUndefined();
  });

  it('remembers nothing after a sign-out', () => {
    expect(redirectFor(anonymous('left'), '/reports', undefined)).toBe('/sign-in');
  });

  it('leads on after the sign-in, to a path of the app only', () => {
    expect(redirectFor(signedIn(FIRST), '/sign-in', '/reports')).toBe('/reports');
    expect(redirectFor(signedIn(FIRST), '/sign-in', 'https://evil.example')).toBe('/');
    expect(redirectFor(signedIn(null), '/sign-in', '/reports')).toBe(
      '/select-tenant?redirect=%2Freports',
    );
  });

  it('asks for a tenant where none is chosen, and lets the switcher be opened', () => {
    expect(redirectFor(signedIn(null), '/', undefined)).toBe('/select-tenant');
    expect(redirectFor(signedIn(null), '/select-tenant', undefined)).toBeUndefined();
    expect(redirectFor(signedIn(FIRST), '/select-tenant', undefined)).toBeUndefined();
  });

  it('waits while nothing is known', () => {
    expect(redirectFor({ kind: 'loading' }, '/reports', undefined)).toBeUndefined();
  });
});
