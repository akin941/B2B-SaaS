/** The tables of this package, for its own queries. */
export type OrgNodeType = 'legal_entity' | 'branch' | 'department' | 'team';
export type OrgNodeStatus = 'active' | 'archived';

// Types, not interfaces: Kysely wants an index signature.
export type OrganizationTables = {
  'app.org_node': {
    tenant_id: string;
    id: string;
    type: OrgNodeType;
    name: string;
    status: OrgNodeStatus;
    parent_id: string | null;
    parent_type: OrgNodeType | null;
    tax_number: string | null;
    country: string | null;
    version: number;
  };
};
