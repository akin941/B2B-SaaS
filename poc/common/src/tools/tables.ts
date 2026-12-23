// The tables of the executor, and the business tables as the tools read and write them. A `date`
// is typed as text and arrives as a `Date` at local midnight (`asDay` in definitions.ts); an
// instant arrives as a `Date`.
import type { Generated } from 'kysely';
import type { PocTables } from '../tables.js';

interface Row {
  tenant_id: string;
  id: string;
}
type Scoped = Row & { owner_membership_id: string; owning_node_id: string; version: number };

export type ProposalState =
  | 'proposed'
  | 'awaiting_approval'
  | 'approved'
  | 'executing'
  | 'executed'
  | 'failed'
  | 'outcome_unknown'
  | 'rejected'
  | 'expired';

export type ToolTables = Pick<PocTables, 'poc.role_profile' | 'poc.role_assignment'> & {
  'poc.membership': Row & {
    user_id: string;
    home_node_id: string;
    status: 'active' | 'inactive';
    version: number;
  };
  'poc.org_node': Row & { parent_id: string | null; type: string };
  'poc.account': Scoped & { name: string; status: string };
  'poc.project': Scoped & {
    account_id: string | null;
    number: string;
    name: string;
    status: 'draft' | 'active' | 'in_review' | 'closed';
    due_date: string;
  };
  'poc.task': Scoped & {
    project_id: string | null;
    title: string;
    description: string;
    assignee_membership_id: string | null;
    due_date: string;
    status: 'todo' | 'in_progress' | 'done';
    completed_at: string | null;
  };
  'poc.document_request_list': Row & { account_id: string | null; project_id: string | null };
  'poc.document_request': Row & {
    list_id: string;
    number: string;
    title: string;
    state: 'requested' | 'received' | 'not_applicable';
    due_date: string;
    requested_from_contact_id: string | null;
    version: number;
  };
  'poc.contact': Row & { email: string; version: number };
  'poc.document': Scoped & { number: string; title: string };
  'poc.document_version': Row & {
    document_id: string;
    version_no: number;
    mime_type: string;
    content_text: string | null;
    content_base64: string | null;
  };
  'poc.run': Row & {
    version: Generated<number>;
    run_id: string;
    membership_id: string;
    tainted: boolean;
    tool_calls: number;
    created_at: Date;
  };
  'poc.run_step': Row & {
    version: Generated<number>;
    run_id: string;
    seq: number | null;
    kind: 'tool_call' | 'approval' | 'recovery';
    request_id: string;
    call_id: string;
    tool_name: string;
    arguments: string;
    decision: 'allowed' | 'denied' | 'needs_approval' | 'error' | null;
    result_status: 'succeeded' | 'failed' | 'not_run' | null;
    outcome: string | null;
    proposal_id: string | null;
    detail: string | null;
    created_at: Date;
  };
  'poc.proposed_action': Row & {
    version: Generated<number>;
    run_id: string;
    call_id: string;
    tool: string;
    tool_version: number;
    arguments: string;
    args_hash: string;
    preview: unknown;
    record_versions: unknown;
    created_by_membership_id: string;
    created_at: Date;
    expires_at: Date;
    idempotency_key: string;
    tainted: boolean;
    state: ProposalState;
    reason: string | null;
    approved_by_membership_id: string | null;
    approved_at: Date | null;
    endpoint: 'idempotent' | 'queryable' | 'unsafe' | null;
    lease_token: string | null;
    lease_until: Date | null;
    sends: Generated<number>;
    attempts: Generated<number>;
    result: unknown;
  };
  'poc.idempotency_key': Row & {
    version: Generated<number>;
    key: string;
    request_hash: string;
    proposal_id: string;
    result: unknown;
    released: Generated<boolean>;
  };
};
