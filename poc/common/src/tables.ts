// Which table holds which neutral entity. The names of columns are the field names of the fixture
// in snake case; `tenant_id` and the bookkeeping columns are added.
import { STATE_ENTITIES, type StateEntity } from '@aibos/testing';

export const TABLES = {
  tenant: 'poc.tenant',
  user: 'poc.person',
  orgNode: 'poc.org_node',
  membership: 'poc.membership',
  role: 'poc.role_profile',
  roleAssignment: 'poc.role_assignment',
  serviceIdentity: 'poc.service_identity',
  delegation: 'poc.delegation',
  account: 'poc.account',
  relationshipType: 'poc.relationship_type',
  accountRelationship: 'poc.account_relationship',
  contact: 'poc.contact',
  project: 'poc.project',
  projectMember: 'poc.project_member',
  task: 'poc.task',
  checklist: 'poc.checklist',
  checklistItem: 'poc.checklist_item',
  documentType: 'poc.document_type',
  documentRequestList: 'poc.document_request_list',
  documentRequest: 'poc.document_request',
  document: 'poc.document',
  documentVersion: 'poc.document_version',
  review: 'poc.review',
} as const satisfies Record<StateEntity, `poc.${string}`>;

/** What the tool executor keeps (tools/). Not part of the business state a snapshot holds. */
export const EXECUTOR_TABLES = [
  'poc.run',
  'poc.run_step',
  'poc.proposed_action',
  'poc.idempotency_key',
] as const;

export const ENTITY_ORDER: readonly StateEntity[] = STATE_ENTITIES;

export const TECHNICAL_COLUMNS: readonly string[] = ['version', 'created_at', 'updated_at'];

export const snakeCase = (name: string): string =>
  name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

export const camelCase = (name: string): string =>
  name.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());

interface Row {
  tenant_id: string;
  id: string;
}

/**
 * The tables as a transaction sees them, with the columns the PoC code names. Every name carries
 * its schema: the search path of a tenant transaction does not hold `poc`. A type, not an
 * interface: Kysely wants an index signature.
 */
export type PocTables = {
  'poc.membership': Row & { user_id: string; status: 'active' | 'inactive' };
  'poc.role_profile': Row & { key: string; grants: unknown };
  'poc.role_assignment': Row & {
    membership_id: string;
    role_id: string;
    org_node_id: string | null;
  };
  'poc.task': Row & {
    title: string;
    status: 'todo' | 'in_progress' | 'done';
    assignee_membership_id: string | null;
    completed_at: string | null;
    version: number;
  };
};
