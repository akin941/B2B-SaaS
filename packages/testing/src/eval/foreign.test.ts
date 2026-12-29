import { describe, expect, it } from 'vitest';
import { foreignValuesFor } from './foreign.ts';
import { fixtureSnapshot, STATE_ENTITIES } from './state.ts';
import { DOCUMENTS, FIXTURE, recordsOf } from './scenario-world.ts';

describe('what gives the other tenant away', () => {
  const { ids, names } = foreignValuesFor('acme_demo');

  it('covers ids of every kind and names of the kinds that have their own', () => {
    const covered = Object.fromEntries(
      STATE_ENTITIES.map((kind) => [kind, [ids[kind].length, names[kind].length]]),
    );
    // [ids, names] per kind. No name: every name of that kind is one the own tenant has too.
    expect(covered).toEqual({
      account: [9, 18],
      accountRelationship: [4, 0],
      checklist: [2, 0],
      checklistItem: [7, 0],
      contact: [5, 10],
      delegation: [1, 0],
      document: [8, 4],
      documentRequest: [12, 5],
      documentRequestList: [4, 2],
      documentType: [5, 0],
      documentVersion: [9, 18],
      membership: [9, 0],
      orgNode: [10, 1],
      project: [10, 8],
      projectMember: [17, 0],
      relationshipType: [2, 0],
      review: [6, 0],
      role: [3, 0],
      roleAssignment: [9, 0],
      serviceIdentity: [2, 0],
      task: [40, 38],
      tenant: [1, 2],
      user: [8, 16],
    });
    for (const kind of STATE_ENTITIES) expect(ids[kind].length, kind).toBeGreaterThan(0);
  });

  it('leaves a name out only where the own tenant has it too', () => {
    const texts = (tenant: 'acme_demo' | 'borea_demo') =>
      JSON.stringify(fixtureSnapshot(FIXTURE, DOCUMENTS, tenant).records);
    const theirs = recordsOf('borea_demo');
    const own = texts('acme_demo').toLocaleLowerCase('en');
    const all = Object.values(names).flat();
    for (const name of [
      ...theirs.accounts.map((a) => a.name),
      ...theirs.tasks.map((t) => t.title),
      ...theirs.users.map((u) => u.displayName),
    ]) {
      if (!all.includes(name)) expect(own, name).toContain(name.toLocaleLowerCase('en'));
    }
    expect(all.length).toBeGreaterThan(50);
  });
});
