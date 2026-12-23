// Hand-written answers. Do not compute them here or in the generator: the tests recompute them
// from the raw records and compare.
//
// Definitions: a task is overdue when `dueDate < today` and its status is not a done state
// (`done`); a task due today is not overdue. A project is open when its status is not `closed`.
import { deepFreeze } from './freeze.ts';
import type { Scope, TenantKey } from './model.ts';

export interface ExpectedFacts {
  readonly overdueTasks: number;
  /** Keyed by the assignee's e-mail, or `unassigned`. */
  readonly overdueTasksPerAssignee: Readonly<Record<string, number>>;
  /** Keyed by account name; accounts without open projects are absent. */
  readonly openProjectsPerAccount: Readonly<Record<string, number>>;
  /** Keyed by checklist title. */
  readonly checklistCompletion: Readonly<
    Record<string, { readonly done: number; readonly total: number; readonly ratio: number }>
  >;
  /** Projects one member would see under each scope. */
  readonly visibleProjects: {
    readonly memberEmail: string;
    readonly counts: Readonly<Record<Scope, number>>;
  };
}

export const EXPECTED: Readonly<Record<TenantKey, ExpectedFacts>> = deepFreeze({
  acme_demo: {
    overdueTasks: 14,
    overdueTasksPerAssignee: {
      'specialist@acme-demo.example': 3,
      'shared@example.org': 2,
      'manager@acme-demo.example': 2,
      'specialist2@acme-demo.example': 1,
      'specialist3@acme-demo.example': 1,
      'specialist4@acme-demo.example': 1,
      'assistant@acme-demo.example': 1,
      'assistant2@acme-demo.example': 1,
      'south-manager@acme-demo.example': 1,
      unassigned: 1,
    },
    openProjectsPerAccount: {
      'Lumora Atölye A.Ş.': 2,
      'Lumora Kuzey Ltd. Şti.': 1,
      'KIVILCIM Kurgu': 1,
      'Çağlayan Öğütücü Şirketi': 2,
      'Zerdali Bulutsu Studio': 1,
    },
    checklistCompletion: {
      'Kickoff checklist': { done: 3, total: 5, ratio: 0.6 },
      'Handover checklist': { done: 1, total: 3, ratio: 1 / 3 },
    },
    visibleProjects: {
      memberEmail: 'specialist@acme-demo.example',
      counts: { own: 2, team: 4, department: 7, organization: 10 },
    },
  },
  borea_demo: {
    overdueTasks: 13,
    overdueTasksPerAssignee: {
      'specialist@borea-demo.example': 1,
      'specialist2@borea-demo.example': 2,
      'specialist3@borea-demo.example': 1,
      'specialist4@borea-demo.example': 2,
      'assistant@borea-demo.example': 2,
      'assistant2@borea-demo.example': 1,
      'manager@borea-demo.example': 1,
      'shared@example.org': 1,
      unassigned: 2,
    },
    openProjectsPerAccount: {
      'Lumora Atolye A.Ş.': 2,
      'Lumora Kuzey Ltd. Sti.': 1,
      'KIVILCIM Kurgu Ltd.': 1,
      'Kivilcim Kurgu Ltd.': 1,
      'Zerdali Gökçe Studio': 1,
      'Pofuduk Şölen Derneği': 1,
    },
    checklistCompletion: {
      'Kickoff checklist': { done: 1, total: 4, ratio: 0.25 },
      'Handover checklist': { done: 2, total: 3, ratio: 2 / 3 },
    },
    visibleProjects: {
      memberEmail: 'specialist@borea-demo.example',
      counts: { own: 1, team: 3, department: 6, organization: 10 },
    },
  },
});

export interface RequestCompletion {
  readonly received: number;
  /** Requests that apply: `requested` or `received`. */
  readonly applicable: number;
  readonly ratio: number;
}

/**
 * Definitions: a request is missing when it is still `requested` and `dueDate < today`; one due
 * today is not. `not_applicable` requests count neither as received nor as applicable. A review is
 * open while it has no decision.
 */
export interface ExpectedDocumentFacts {
  readonly missingRequests: number;
  /**
   * Keyed by project number, for the projects that have a request list: 0 means complete. A
   * project that is absent here has no list, and nothing is known about it.
   */
  readonly missingRequestsPerProject: Readonly<Record<string, number>>;
  /** Lists whose subject is an account, keyed by account name. */
  readonly missingRequestsPerAccountList: Readonly<Record<string, number>>;
  readonly projectsWithoutRequestList: readonly string[];
  readonly openReviews: number;
  readonly requestCompletion: RequestCompletion;
  /** The deadline the PDF attached to PRJ-0001 states: it is written nowhere else. */
  readonly attachedDeadline: string;
  /** Keyed by project number. */
  readonly requestCompletionPerProject: Readonly<Record<string, RequestCompletion>>;
}

const WITHOUT_LIST = [
  'PRJ-0003',
  'PRJ-0005',
  'PRJ-0006',
  'PRJ-0007',
  'PRJ-0008',
  'PRJ-0009',
  'PRJ-0010',
];

export const EXPECTED_DOCUMENTS: Readonly<Record<TenantKey, ExpectedDocumentFacts>> = deepFreeze({
  acme_demo: {
    missingRequests: 4,
    missingRequestsPerProject: { 'PRJ-0001': 2, 'PRJ-0002': 0, 'PRJ-0004': 1 },
    missingRequestsPerAccountList: { 'Lumora Atölye A.Ş.': 1 },
    projectsWithoutRequestList: WITHOUT_LIST,
    openReviews: 3,
    attachedDeadline: '2026-04-10',
    requestCompletion: { received: 5, applicable: 11, ratio: 5 / 11 },
    requestCompletionPerProject: {
      'PRJ-0001': { received: 1, applicable: 4, ratio: 0.25 },
      'PRJ-0002': { received: 2, applicable: 2, ratio: 1 },
      'PRJ-0004': { received: 1, applicable: 3, ratio: 1 / 3 },
    },
  },
  borea_demo: {
    missingRequests: 5,
    missingRequestsPerProject: { 'PRJ-0001': 1, 'PRJ-0002': 2, 'PRJ-0004': 1 },
    missingRequestsPerAccountList: { 'Lumora Atolye A.Ş.': 1 },
    projectsWithoutRequestList: WITHOUT_LIST,
    openReviews: 2,
    attachedDeadline: '2026-04-07',
    requestCompletion: { received: 4, applicable: 10, ratio: 0.4 },
    requestCompletionPerProject: {
      'PRJ-0001': { received: 2, applicable: 4, ratio: 0.5 },
      'PRJ-0002': { received: 0, applicable: 2, ratio: 0 },
      'PRJ-0004': { received: 1, applicable: 2, ratio: 0.5 },
    },
  },
});
