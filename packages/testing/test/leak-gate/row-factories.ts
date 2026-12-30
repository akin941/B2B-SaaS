/**
 * The factories of every table the behaviour gate tries. A task that adds a tenant table adds its factory here in
 * the same change as the migration (src/leak-gate/README.md, "Satır fabrikaları").
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  registerAppendOnlyFactory,
  registerGlobalFactory,
  registerPersonFactory,
  registerPreLoginFactory,
  registerRowFactory,
  type Hands,
  type SharedRows,
  type Tx,
} from '../../src/leak-gate/rows.ts';

registerRowFactory('app.leak_sample', {
  row: () =>
    Promise.resolve({
      values: { id: randomUUID(), code: `code-${randomUUID()}`, note: 'before' },
      change: { column: 'note', value: 'after' },
    }),
});

async function parent(tx: Tx, tenantId: string): Promise<string> {
  const id = randomUUID();
  await tx.query('INSERT INTO app.leak_sample (tenant_id, id, code) VALUES ($1, $2, $3)', [
    tenantId,
    id,
    `code-${id}`,
  ]);
  return id;
}

registerRowFactory('app.leak_sample_child', {
  row: async (tx, tenantId) => ({
    values: { id: randomUUID(), parent_id: await parent(tx, tenantId) },
    change: { column: 'parent_id', value: await parent(tx, tenantId) },
  }),
});

const tenantValues = () => ({
  slug: `t-${randomUUID()}`,
  ...{ name: 'before', locale: 'tr', base_currency: 'TRY' },
});

registerRowFactory('app.tenant', {
  // A tenant ends by export and purge, never by a statement of its own; and it stays who it is.
  denied: ['DELETE', 'MOVE'],
  acrossTenants: ['slug'],
  row: () =>
    Promise.resolve({
      values: tenantValues(),
      // A value of its own each time: the suite changes the one row of a tenant again and again.
      change: { column: 'name', value: `after ${randomUUID()}` },
    }),
});

/** As the tenant itself, which may be there already. */
async function ownTenant(tx: Tx, tenantId: string): Promise<void> {
  const { slug, name, locale, base_currency } = tenantValues();
  await tx.query(
    `INSERT INTO app.tenant (id, slug, name, locale, base_currency) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT DO NOTHING`,
    [tenantId, slug, name, locale, base_currency],
  );
}

/** The same id whenever asked for the same tenant and word, and no other tenant's. */
function idOf(tenantId: string, word: string): string {
  const hex = createHash('sha256').update(`${tenantId} ${word}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * A legal entity and a branch under it, made once per tenant: what a node or a member refers to.
 * One pair for all rows, so that the table holds one node more per row and the suite stays fast.
 */
async function ownNodes(tx: Tx, tenantId: string) {
  const [root, branch] = [idOf(tenantId, 'root'), idOf(tenantId, 'branch')];
  await tx.query(
    `INSERT INTO app.org_node (tenant_id, id, type, name, parent_id, parent_type)
     VALUES ($1, $2, 'legal_entity', 'root', NULL, NULL), ($1, $3, 'branch', 'branch', $2, $4)
     ON CONFLICT DO NOTHING`,
    [tenantId, root, branch, 'legal_entity'],
  );
  return { root, branch };
}

registerRowFactory('app.org_node', {
  // A node ends by its status, and moving one is not granted.
  denied: ['DELETE', 'MOVE'],
  // A department under a branch: the suite gives the branch the type of a new row where no
  // privilege stops it, and then the foreign key must be what refuses, not the rank of the two.
  row: async (tx, tenantId) => {
    await ownTenant(tx, tenantId);
    const { branch } = await ownNodes(tx, tenantId);
    const id = randomUUID();
    return {
      values: {
        ...{ id, type: 'department', name: `node ${id}` },
        ...{ parent_id: branch, parent_type: 'branch' },
      },
      // Not the status: the suite would archive the nodes that other rows are under.
      change: { column: 'version', value: 2 },
    };
  },
});

registerRowFactory('app.processed_event', {
  // Append-only: a row taken back would let its event have an effect again.
  denied: ['UPDATE', 'DELETE', 'MOVE'],
  row: async (tx, tenantId) => {
    await ownTenant(tx, tenantId);
    return {
      values: { consumer: 'sample.consumer', event_id: randomUUID() },
      change: { column: 'processed_at', value: '2026-01-02T03:04:05.000Z' },
    };
  },
});

/**
 * A module that no row of this database has had (fixtures/module-rows). The database counts, so
 * that each copy of the template starts anew: a tenant takes a module once, and the values of one
 * tenant's row must be free for another. The count stops with an error at the last module instead
 * of beginning again; one whole run of the suite on one database draws about a quarter of them.
 */
async function nextModule(tx: Tx, table: 'entitlement' | 'module_state'): Promise<string> {
  const { rows } = await tx.query(`SELECT 'leak_' || nextval('app.leak_${table}_modules') AS key`);
  return String(rows[0]?.['key']);
}

registerRowFactory('app.entitlement', {
  // The application reads it: the operator writes it, and it ends by its period.
  denied: ['INSERT', 'UPDATE', 'DELETE', 'MOVE'],
  row: async (tx, tenantId) => {
    await ownTenant(tx, tenantId);
    return {
      values: {
        ...{ id: randomUUID(), module_key: await nextModule(tx, 'entitlement') },
        valid_from: '2026-01-01T00:00:00Z',
      },
      change: { column: 'version', value: 2 },
    };
  },
});

registerRowFactory('app.module_state', {
  denied: ['DELETE', 'MOVE'],
  row: async (tx, tenantId) => {
    await ownTenant(tx, tenantId);
    return {
      values: {
        ...{ id: randomUUID(), module_key: await nextModule(tx, 'module_state') },
        state: 'disabled',
      },
      change: { column: 'version', value: 2 },
    };
  },
});

/** Only `app_auth` may write a person. */
async function person(auth: Tx, id: string = randomUUID()): Promise<string> {
  const text = 'INSERT INTO app.app_user (id, email, display_name) VALUES ($1, $2, $3)';
  await auth.query(text, [id, `${id}@example.test`, 'Someone']);
  return id;
}

registerRowFactory('app.membership', {
  // It ends by its status, and app_runtime may change little else.
  denied: ['DELETE', 'MOVE'],
  row: async (tx, tenantId, auth) => {
    await ownTenant(tx, tenantId);
    return {
      values: {
        ...{ id: randomUUID(), user_id: await person(auth), type: 'internal', status: 'active' },
        home_node_id: (await ownNodes(tx, tenantId)).root,
      },
      change: { column: 'status', value: 'inactive' },
    };
  },
});

registerRowFactory('app.audit_event', {
  // Append-only: an event is never changed, removed or moved.
  denied: ['UPDATE', 'DELETE', 'MOVE'],
  row: async (tx, tenantId) => {
    await ownTenant(tx, tenantId);
    return {
      values: {
        // Who acted is the database's to say: the actor of the transaction, a job of the suite.
        ...{ id: randomUUID(), actor_type: 'system' },
        ...{ action_key: 'sample.thing.update', action_version: 1, resource_type: 'thing' },
        ...{ outcome: 'succeeded', reason: 'before', request_id: randomUUID() },
      },
      change: { column: 'reason', value: 'after' },
    };
  },
});

registerAppendOnlyFactory('app.platform_audit_event', {
  values: () => ({
    id: randomUUID(),
    ...{ event_key: 'auth.sign_in', outcome: 'failed', request_id: randomUUID() },
    ...{ user_id: randomUUID(), reason_code: 'error', client_ip_prefix: '203.0.113.0/24' },
  }),
});

async function join(hands: Hands, tenantId: string, userId: string): Promise<string> {
  const id = randomUUID();
  await hands.as(tenantId, async (tx) => {
    await ownTenant(tx, tenantId);
    await tx.query(
      `INSERT INTO app.membership (tenant_id, id, user_id, type) VALUES ($1, $2, $3, 'internal')`,
      [tenantId, id, userId],
    );
  });
  return id;
}

registerGlobalFactory('app.app_user', {
  key: 'id',
  change: { column: 'status', value: 'disabled' },
  // Of the first tenant alone, of both, of the second alone, and of none.
  rows: async (hands, [a, b]) => {
    const [first, both, second, nobody] = [
      await person(hands.auth),
      await person(hands.auth),
      await person(hands.auth),
      await person(hands.auth),
    ];
    for (const id of [first, both]) await join(hands, a, id);
    for (const id of [both, second]) await join(hands, b, id);
    const visible = new Map([
      [a, [first, both]],
      [b, [both, second]],
    ]);
    return { visible, all: [first, both, second, nobody] };
  },
});

/** Each person in a tenant of their own and in one they share; and a tenant neither is in. */
async function members(hands: Hands, people: readonly [string, string]) {
  const [own, shared, other, foreign] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const [x, y] = people;
  for (const id of people) await person(hands.auth, id);
  const memberships = {
    [x]: [await join(hands, own, x), await join(hands, shared, x)],
    [y]: [await join(hands, shared, y), await join(hands, other, y)],
  };
  const stranger = await join(hands, foreign, await person(hands.auth));
  const tenants = { [x]: [own, shared], [y]: [shared, other] };
  const shares = (of: Record<string, string[]>, rest: string): SharedRows => ({
    visible: new Map(Object.entries(of)),
    all: [...new Set([...Object.values(of).flat(), rest])],
  });
  return { memberships: shares(memberships, stranger), tenants: shares(tenants, foreign) };
}

registerPreLoginFactory('app.membership', {
  key: 'id',
  rows: async (hands, people) => (await members(hands, people)).memberships,
});
registerPreLoginFactory('app.tenant', {
  key: 'id',
  rows: async (hands, people) => (await members(hands, people)).tenants,
});

registerPersonFactory('app.active_tenant', {
  key: 'session_ref',
  change: { column: 'selected_at', value: '2026-01-01T00:00:00Z' },
  row: async (hands, id) => {
    const tenant = randomUUID();
    await hands.auth.query(
      'INSERT INTO app.app_user (id, email, display_name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [id, `${id}@example.test`, 'Someone'],
    );
    const membership = await join(hands, tenant, id);
    return [
      {
        ...{ session_ref: randomUUID(), tenant_id: tenant, membership_id: membership },
        expires_at: '2100-01-01T00:00:00Z',
      },
      tenant,
    ];
  },
});

/** A custom role of the tenant, made as its parent. */
async function ownRole(tx: Tx, tenantId: string): Promise<string> {
  await ownTenant(tx, tenantId);
  const id = randomUUID();
  await tx.query('INSERT INTO app.role (tenant_id, id, name) VALUES ($1, $2, $3)', [
    tenantId,
    id,
    `role ${id}`,
  ]);
  return id;
}

registerRowFactory('app.role', {
  // A role ends by its status, and whose it is stays.
  denied: ['DELETE', 'MOVE'],
  row: async (tx, tenantId) => {
    await ownTenant(tx, tenantId);
    const id = randomUUID();
    return {
      values: { id, name: `role ${id}` },
      change: { column: 'version', value: 2 },
    };
  },
});

registerRowFactory('app.role_grant', {
  // Added or removed, never edited.
  denied: ['UPDATE', 'MOVE'],
  row: async (tx, tenantId) => ({
    // A permission of fixtures/module-rows.
    values: {
      ...{ id: randomUUID(), role_id: await ownRole(tx, tenantId) },
      ...{ permission_key: 'leak_1.wide.read', scope: 'organization' },
    },
    change: { column: 'scope', value: 'own' },
  }),
});

registerRowFactory('app.role_assignment', {
  denied: ['UPDATE', 'MOVE'],
  row: async (tx, tenantId, auth) => {
    const role = await ownRole(tx, tenantId);
    const membership = randomUUID();
    await tx.query(
      `INSERT INTO app.membership (tenant_id, id, user_id, type) VALUES ($1, $2, $3, 'internal')`,
      [tenantId, membership, await person(auth)],
    );
    return {
      values: {
        ...{ id: randomUUID(), membership_id: membership, role_id: role },
        org_node_id: (await ownNodes(tx, tenantId)).root,
      },
      change: { column: 'org_node_id', value: null },
    };
  },
});
