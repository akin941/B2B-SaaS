/** Who an event may come from. Publishing asks before the database, the worker again after it. */
import type { Actor } from '@aibos/contracts';

/**
 * Our own code that acts without a person, by the name it is given at `issueTenantContext`. A closed
 * list: a job that names another one is refused. Whoever adds a name says here what acts under it.
 */
const SYSTEM_ACTORS: ReadonlySet<string> = new Set([
  // provisionTenant of packages/platform: makes a tenant that has no member yet.
  'tenant-provisioning',
]);

export type ActorProblem = 'agent-actor' | 'unknown-system-actor';

/** Agents get a record that can be verified with the service identities (A2-06); none until then. */
export function actorProblem(actor: Actor): ActorProblem | undefined {
  if (actor.type === 'agent') return 'agent-actor';
  if (actor.type === 'system' && !SYSTEM_ACTORS.has(actor.name)) return 'unknown-system-actor';
  return undefined;
}
