/** The tables of this package, and those of others that it reads, for its own queries. */
import type { Generated } from 'kysely';
import type { Scope } from './catalogue.ts';

export type RoleStatus = 'active' | 'archived';

// Types, not interfaces: Kysely wants an index signature.
export type AuthzTables = {
  'app.role': {
    tenant_id: string;
    id: string;
    preset_key: string | null;
    name: string;
    description: string;
    status: RoleStatus;
    version: number;
    updated_at: Generated<Date>;
  };
  'app.role_grant': {
    tenant_id: string;
    id: string;
    role_id: string;
    permission_key: string;
    scope: Scope;
  };
  'app.role_assignment': {
    tenant_id: string;
    id: string;
    membership_id: string;
    role_id: string;
    org_node_id: string | null;
    assigned_by: Generated<string>;
    assigned_at: Generated<Date>;
  };
  /** Global, written at deploy (sync.ts). */
  'app.permission': { key: string; scopes: string[]; removed_at: Date | null };
  /** Of @aibos/identity. */
  'app.membership': {
    id: string;
    type: 'internal' | 'external';
    status: 'active' | 'inactive';
  };
  /** Of @aibos/organization. */
  'app.org_node': { id: string; status: 'active' | 'archived' };
};
