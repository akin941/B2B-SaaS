/** Which context objects are real: made here, for one `Db`. */
import { TenantContext, type Actor } from '@aibos/contracts';
import { TenantContextError } from './errors.ts';
import type { Db } from './contract.ts';

/** The fields of a `TenantContext`, before their format is checked. */
export interface TenantContextInput {
  readonly tenantId: string;
  readonly actor:
    | { readonly type: 'human'; readonly userId: string; readonly membershipId: string }
    | {
        readonly type: 'agent';
        readonly serviceIdentityId: string;
        readonly onBehalfOf?: { readonly userId: string; readonly membershipId: string };
      }
    | { readonly type: 'system'; readonly name: string };
  readonly requestId: string;
}

const databases = new WeakSet<Db>();
const issued = new WeakMap<object, Db>();

/** Called by `createDb` alone. */
export function registerDb(db: Db): void {
  databases.add(db);
}

function deepFreeze<T extends object>(value: T): T {
  for (const inner of Object.values(value)) {
    if (typeof inner === 'object' && inner !== null) deepFreeze(inner as object);
  }
  return Object.freeze(value);
}

/**
 * The only way to a context that `db.withTenantTx` accepts: this very object, for this very `db`.
 *
 * Callers must take the input from a membership they have just verified in the database, or from
 * a job envelope they have verified against it. A request body, a header, a tool argument or a
 * model's output is never a source of it. Where our own code acts, the actor is
 * `{ type: 'system', name }`.
 *
 * @throws TenantContextError naming the fields that are wrong, never their values
 */
export function issueTenantContext(db: Db, input: TenantContextInput): TenantContext {
  if (!databases.has(db)) throw new TenantContextError('A context is issued for a Db of createDb');
  const parsed = TenantContext.safeParse(input);
  if (!parsed.success) {
    const fields = parsed.error.issues.map(({ path }) => path.join('.') || 'input');
    throw new TenantContextError(`Invalid tenant context: ${[...new Set(fields)].join(', ')}`);
  }
  const context = deepFreeze(parsed.data);
  issued.set(context, db);
  return context;
}

/** Throws unless `issueTenantContext` made this object for this `db`. */
export function assertIssued(db: Db, context: unknown): asserts context is TenantContext {
  const owner = typeof context === 'object' && context !== null ? issued.get(context) : undefined;
  if (owner === undefined) {
    throw new TenantContextError('Not a tenant context issued by issueTenantContext');
  }
  if (owner !== db) throw new TenantContextError('The tenant context was issued for another Db');
}

/**
 * What `app.actor_id` is set to. Two things in the database rely on it, so a change of its form is
 * a migration of both (README.md, "`app.actor_id`"): the audit events of the transaction take it as
 * who acted (packages/audit), and a job is taken only from the actor it names (packages/events).
 */
export function actorId(actor: Actor): string {
  switch (actor.type) {
    case 'human':
      return actor.membershipId;
    case 'agent':
      return actor.serviceIdentityId;
    case 'system':
      return `system:${actor.name}`;
  }
}
