/** Where a person belongs, as plain functions: no router, no React. */
import type { Session } from '../state/store.ts';

export const SIGN_IN = '/sign-in';
export const SELECT_TENANT = '/select-tenant';
export const HOME = '/';

const NOWHERE = 'http://app.invalid';

/**
 * A redirect target out of an address bar: a path within the app, or nothing. `//host`, a scheme,
 * a backslash and control characters all lead, or can be made to lead, to another site.
 */
export function safeRedirect(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) {
    return undefined;
  }
  if (/[\\\p{Cc}]/u.test(value)) return undefined;
  // The router decodes the path, and draws an empty page where it cannot: `/%zz`.
  try {
    decodeURI(value);
  } catch {
    return undefined;
  }
  const url = new URL(value, NOWHERE);
  // Dot segments are resolved by now: what is left may still begin with two slashes.
  if (url.origin !== NOWHERE || url.pathname.startsWith('//')) return undefined;
  if (url.pathname === SIGN_IN) return undefined;
  return `${url.pathname}${url.search}${url.hash}`;
}

const withRedirect = (path: string, target: string | undefined): string =>
  target === undefined || target === HOME || target.startsWith(SELECT_TENANT)
    ? path
    : `${path}?redirect=${encodeURIComponent(target)}`;

/**
 * Where to go instead of `pathname`, or nothing where the person may stay. `redirect` is the
 * unchecked parameter of the current address.
 */
export function redirectFor(
  session: Session,
  pathname: string,
  redirect: unknown,
): string | undefined {
  if (session.kind === 'anonymous') {
    if (pathname === SIGN_IN) return undefined;
    // After signing out nobody is to be led back to where they were.
    return withRedirect(SIGN_IN, session.why === 'left' ? undefined : safeRedirect(pathname));
  }
  if (session.kind !== 'signed-in') return undefined;
  const chosen = session.view.activeMembershipId !== null;
  const wanted = safeRedirect(redirect);
  if (pathname === SIGN_IN) {
    return chosen ? (wanted ?? HOME) : withRedirect(SELECT_TENANT, wanted);
  }
  if (!chosen && pathname !== SELECT_TENANT) {
    return withRedirect(SELECT_TENANT, safeRedirect(pathname));
  }
  return undefined;
}
