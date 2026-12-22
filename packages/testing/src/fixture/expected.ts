// Hand-written answers. Do not compute them here or in the generator: the tests recompute them
// from the raw records and compare.
//
// Definitions: a task is overdue when `dueDate < today` and its status is not a done state
// (`done`); a task due today is not overdue. A project is open when its status is not `closed`.
import { deepFreeze } from './freeze.js';
import type { Scope, TenantKey } from './model.js';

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
