/**
 * The rule of assignment that the policy engine (A2-03) applies before it calls `assignRole`:
 * nobody gives more than they hold themselves. Pure; nothing here decides a request.
 */
import type { Grant } from './presets.ts';
import { scopeRank } from './presets.ts';

/** A grant that a person holds, and the node its assignment is bound to (`null`: the tenant). */
export interface HeldGrant extends Grant {
  readonly orgNodeId: string | null;
}

/**
 * The grants of a role that would pass beyond what the giver holds, if the role were assigned at
 * `target` (`null`: the whole tenant). Empty: the giver holds at least as much.
 *
 * A held grant covers a wanted one of the same permission where its scope reaches as far, in the
 * order of `SCOPES`, and its assignment holds the target: the whole tenant holds everything, a
 * node holds itself and what `contains` says is below it, and nothing but the tenant holds the
 * tenant.
 */
export function exceedingGrants(
  held: readonly HeldGrant[],
  wanted: readonly Grant[],
  target: string | null,
  contains: (ancestorId: string, nodeId: string) => boolean,
): Grant[] {
  const holds = (at: string | null): boolean =>
    at === null || (target !== null && (at === target || contains(at, target)));
  return wanted.filter(
    ({ permission, scope }) =>
      !held.some(
        (each) =>
          each.permission === permission &&
          scopeRank(each.scope) >= scopeRank(scope) &&
          holds(each.orgNodeId),
      ),
  );
}
