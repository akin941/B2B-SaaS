/** The memberships of the fixture's people, as sign-in asks for them. */
import { UserId } from '@aibos/contracts';
import { withSeededDatabase, type SeededDatabase } from '@aibos/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { listMembershipsForUser } from '../src/index.ts';

let seeded: SeededDatabase;
beforeAll(async () => {
  seeded = await withSeededDatabase();
});
afterAll(async () => {
  await seeded.close();
});

it.each([
  ['shared@example.org', ['acme-demo', 'borea-demo']],
  ['inactive@example.org', []],
  ['unaffiliated@example.org', []],
  ['manager@acme-demo.example', ['acme-demo']],
])('lists the tenants of %s', async (email, slugs) => {
  const user = seeded.fixture.users.find((u) => u.email === email);
  if (!user) throw new Error(`no fixture user ${email}`);
  const found = await listMembershipsForUser(seeded.authDb, UserId.parse(user.id));
  expect(found.map(({ slug }) => slug)).toEqual(slugs);
});

// Or the empty lists above would prove nothing: the inactive person does have a membership.
it('has an inactive membership for the inactive person', () => {
  const user = seeded.fixture.users.find((u) => u.email === 'inactive@example.org');
  const own = seeded.fixture.memberships.filter((m) => m.userId === user?.id);
  expect(own.map(({ status }) => status)).toEqual(['inactive']);
});
