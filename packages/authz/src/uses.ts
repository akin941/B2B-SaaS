/** Whatever names a permission is held to the catalogue, before the first request. */
import { CatalogueError, type Catalogue } from './catalogue.ts';
import type { PermissionKey } from './permission.ts';

export interface PermissionUses {
  /** Tenant routes. */
  readonly routes: readonly {
    readonly id: string;
    readonly method: string;
    readonly permission: PermissionKey;
    /** A route that is no `GET` and changes nothing. */
    readonly reads?: boolean;
  }[];
  /** Commands and queries. */
  readonly operations: readonly { readonly id: string; readonly permission: PermissionKey }[];
  /** What the interim policy gives every member: read permissions alone. */
  readonly memberPermissions: readonly PermissionKey[];
}

/** @throws CatalogueError listing every use that does not fit */
export function assertCatalogued(catalogue: Catalogue, uses: PermissionUses): void {
  const problems: string[] = [];
  const named = (who: string, key: string) => {
    const found = catalogue.find(key);
    if (!found) problems.push(`${who} names ${key}, which no package declares`);
    return found;
  };
  for (const { id, method, permission, reads } of uses.routes) {
    const effect = named(`route ${id}`, permission)?.effect;
    const reading = method === 'GET' || reads === true;
    if (effect === 'read' && !reading) {
      problems.push(
        `route ${id}: ${method} with the read permission ${permission}; a route that changes ` +
          'nothing says reads: true',
      );
    }
    if (effect === 'write' && reading) {
      problems.push(`route ${id}: it only reads, with the write permission ${permission}`);
    }
  }
  for (const { id, permission } of uses.operations) named(`operation ${id}`, permission);
  for (const permission of uses.memberPermissions) {
    if (named('the interim policy', permission)?.effect === 'write') {
      problems.push(`the interim policy gives every member the write permission ${permission}`);
    }
  }
  if (problems.length > 0) throw new CatalogueError(problems.join('; '));
}
