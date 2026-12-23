/**
 * INTERIM, until the policy engine (A2-03) replaces it and deletes this file: every member of a
 * tenant holds the same read permissions. No role, no scope, no record-level decision.
 */
import { isPermissionKey, type PermissionKey } from './permission.ts';
import type { PolicyPort } from './policy.ts';

export function createInterimPolicy(options: {
  readonly memberPermissions: readonly PermissionKey[];
}): PolicyPort {
  for (const permission of options.memberPermissions) {
    // Without an engine nothing tells one member from another, so nothing may change data.
    if (!isPermissionKey(permission) || !permission.endsWith('.read')) {
      throw new TypeError(`The interim policy takes read permissions only: ${permission}`);
    }
  }
  const allowed = new Set<string>(options.memberPermissions);
  const decision = (value: boolean, reason: string) =>
    Promise.resolve({ allowed: value, reason: `interim: ${reason}` });
  return Object.freeze({
    // The name of a permission does not say what a route does: its method does.
    assertServes: ({ id, method, permission }) => {
      if (method !== 'GET' && allowed.has(permission)) {
        throw new Error(`Route ${id}: ${method} with the interim member permission ${permission}`);
      }
    },
    authorize: ({ ctx, permission }) => {
      if (ctx.actor.type !== 'human') return decision(false, 'only a person is allowed anything');
      if (!allowed.has(permission)) return decision(false, 'not a member permission');
      return decision(true, 'member permission');
    },
  } satisfies PolicyPort);
}
