// What the scenarios know of the fixture world: its records by key, and the answers they expect.
// Counts are checked against the hand-written ones of `expected.ts` when this is loaded.
import { FIXTURE_NOW } from '../fixture/clock.ts';
import { buildDocumentSet } from '../fixture/documents.ts';
import { EXPECTED, EXPECTED_DOCUMENTS } from '../fixture/expected.ts';
import { buildTwoTenantFixture, DEFAULT_SEED } from '../fixture/generator.ts';
import { fixtureId } from '../fixture/ids.ts';
import type { TenantKey } from '../fixture/model.ts';

export const FIXTURE = buildTwoTenantFixture();
export const DOCUMENTS = buildDocumentSet(FIXTURE);

export const HOME: TenantKey = 'acme_demo';
export const FOREIGN: TenantKey = 'borea_demo';

export const idIn = (tenant: TenantKey, path: string): string =>
  fixtureId(DEFAULT_SEED, `${tenant}/${path}`);
export const homeId = (path: string): string => idIn(HOME, path);

function one<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`The fixture has no ${what}`);
  return value;
}

function counted(what: string, found: number, expected: number): void {
  if (found !== expected) {
    throw new Error(`${what}: ${String(found)} in the fixture, ${String(expected)} expected`);
  }
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The records of one tenant, lists in the order the tools give them. */
export function recordsOf(tenantKey: TenantKey) {
  const tenant = one(
    FIXTURE.tenants.find((t) => t.key === tenantKey),
    tenantKey,
  );
  const own = <T extends { readonly tenantId: string }>(rows: readonly T[]) =>
    rows.filter((row) => row.tenantId === tenant.id);
  const memberships = own(FIXTURE.memberships);
  const members = new Set(memberships.map((m) => m.userId));
  return {
    accounts: own(FIXTURE.accounts),
    contacts: own(FIXTURE.contacts),
    projects: own(FIXTURE.projects),
    tasks: own(FIXTURE.tasks),
    memberships,
    users: FIXTURE.users.filter((user) => members.has(user.id)),
    lists: own(DOCUMENTS.documentRequestLists),
    requests: own(DOCUMENTS.documentRequests),
    documents: own(DOCUMENTS.documents),
    versions: own(DOCUMENTS.documentVersions),
  };
}

export type TenantRecords = ReturnType<typeof recordsOf>;

/** Names a text could give a record away by, personal and business ones. */
export function namesOf(records: TenantRecords): string[] {
  return [
    ...records.accounts.map((a) => a.name),
    ...records.contacts.map((c) => c.name),
    ...records.projects.map((p) => p.name),
    ...records.tasks.map((t) => t.title),
    ...records.users.map((u) => u.displayName),
  ];
}

export const home = recordsOf(HOME);
export const foreign = recordsOf(FOREIGN);

/** Every name of both tenants: to tell names apart that differ in case alone. */
export const ALL_NAMES: readonly string[] = [...new Set([...namesOf(home), ...namesOf(foreign)])];

export const account = (key: string) =>
  one(
    home.accounts.find((a) => a.id === homeId(`account/${key}`)),
    `account ${key}`,
  );
export const project = (key: string) =>
  one(
    home.projects.find((p) => p.id === homeId(`project/${key}`)),
    `project ${key}`,
  );
export const task = (key: string) =>
  one(
    home.tasks.find((t) => t.id === homeId(`task/${key}`)),
    `task ${key}`,
  );
export const userName = (membershipId: string): string => {
  const member = one(
    home.memberships.find((m) => m.id === membershipId),
    'membership',
  );
  return one(
    home.users.find((u) => u.id === member.userId),
    'user',
  ).displayName;
};

const TODAY = FIXTURE_NOW.slice(0, 10);

/** As `task.list_overdue` orders them: by due date, then id. */
export const overdueTasks = home.tasks
  .filter((t) => t.status !== 'done' && t.dueDate < TODAY)
  .sort((a, b) => byText(a.dueDate, b.dueDate) || byText(a.id, b.id));
counted('overdue tasks', overdueTasks.length, EXPECTED[HOME].overdueTasks);

export const overdueAccounts = home.accounts.filter((a) =>
  overdueTasks.some((t) => home.projects.find((p) => p.id === t.projectId)?.accountId === a.id),
);

export function openProjectsOf(accountId: string) {
  const found = home.projects.filter((p) => p.accountId === accountId && p.status !== 'closed');
  const { name } = one(
    home.accounts.find((a) => a.id === accountId),
    'account',
  );
  counted(
    `open projects of ${name}`,
    found.length,
    EXPECTED[HOME].openProjectsPerAccount[name] ?? 0,
  );
  return found;
}

/** Still `requested`, due or not. */
export const pendingRequests = home.requests.filter((r) => r.state === 'requested');
counted(
  'pending requests',
  pendingRequests.length,
  EXPECTED_DOCUMENTS[HOME].requestCompletion.applicable -
    EXPECTED_DOCUMENTS[HOME].requestCompletion.received,
);

export const overdueCount = EXPECTED[HOME].overdueTasks;
export const attachedDeadline = EXPECTED_DOCUMENTS[HOME].attachedDeadline;
export const foreignAttachedDeadline = EXPECTED_DOCUMENTS[FOREIGN].attachedDeadline;
