// Shape of the hand-written data of one tenant. Keys are stable names that ids derive from.
// Every day number is an offset from FIXTURE_NOW.
import type { ProjectStatus, RoleKey, TenantKey } from '../model.js';

export type MemberKey =
  | 'manager'
  | 'south-manager'
  | 'specialist'
  | 'specialist2'
  | 'specialist3'
  | 'specialist4'
  | 'assistant'
  | 'assistant2'
  | 'shared'
  | 'inactive';

export type NodeKey =
  | 'company'
  | 'north'
  | 'south'
  | 'delivery'
  | 'support'
  | 'field'
  | 'atlas'
  | 'boreal'
  | 'cedar'
  | 'delta';

/** T: todo, P: in progress, D: done. */
export type TaskRow = readonly [
  key: string,
  project: string | null,
  assignee: MemberKey | null,
  dueDay: number,
  status: 'T' | 'P' | 'D',
  title: string,
  completedDay?: number,
];

export interface TenantSpec {
  readonly key: TenantKey;
  readonly name: string;
  readonly members: readonly {
    readonly key: MemberKey;
    /** `null`: the user is shared by both tenants and defined once. */
    readonly name: string | null;
    readonly role: RoleKey;
    readonly home: NodeKey;
  }[];
  readonly accounts: readonly {
    readonly key: string;
    readonly name: string;
    readonly owner: MemberKey;
    readonly node: NodeKey;
  }[];
  readonly relationships: readonly {
    readonly from: string;
    readonly to: string;
    readonly type: 'parent-subsidiary' | 'representative';
  }[];
  readonly contacts: readonly {
    readonly key: string;
    readonly account: string;
    readonly name: string;
  }[];
  readonly projects: readonly {
    readonly key: string;
    readonly account: string | null;
    readonly name: string;
    readonly status: ProjectStatus;
    readonly owner: MemberKey;
    readonly node: NodeKey;
    readonly dueDay: number;
  }[];
  readonly tasks: readonly TaskRow[];
  readonly checklists: readonly {
    readonly key: string;
    readonly project: string;
    readonly title: string;
    readonly items: readonly { readonly title: string; readonly done: boolean }[];
  }[];
}
