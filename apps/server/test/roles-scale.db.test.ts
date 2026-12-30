/**
 * The read that the policy engine does for a member (`memberGrants`) in a large tenant: 200 roles of
 * 200 grants each and 5,000 members. It goes by the indexes and touches the rows of that member
 * alone, as `app_runtime` under row-level security.
 */
import type { ScratchDb } from '@aibos/db/test-support';
import { findMigrationRoots } from '@aibos/db/migrate';
import { createScratchDatabase, localConnection, repositoryRoot } from '@aibos/db/test-support';
import { memberGrantsQuery } from '@aibos/authz';
import { MembershipId } from '@aibos/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRolesWorld, type RolesWorld, type Tenant } from './support/roles-world.ts';

const [ROLES, GRANTS, MEMBERS, HELD] = [200, 200, 5_000, 3];

/** Every migration in a database of its own. */
const migrated = async () => ({
  scratch: await createScratchDatabase({
    migrationRoots: await findMigrationRoots(repositoryRoot),
  }),
  connection: localConnection,
});

let world: RolesWorld<ScratchDb>;
let tenant: Tenant;
let member: string;

beforeAll(async () => {
  world = await createRolesWorld(await migrated());
  // Two tenants of the same size: the other one must not be read either.
  const tenants = [await world.tenant(), await world.tenant()];
  const [first] = tenants;
  if (!first) throw new Error('no tenant');
  tenant = first;
  await world.superuser.query(`
    INSERT INTO app.module (key, kind) VALUES ('bulk', 'optional');
    INSERT INTO app.permission (key, module_key, resource, action, effect, scopes, description)
      SELECT 'bulk.r' || n || '.read', 'bulk', 'r' || n, 'read', 'read', '{organization}', 'x'
      FROM generate_series(1, ${String(GRANTS)}) AS n`);
  for (const { id } of tenants) {
    await world.superuser.query(`
      INSERT INTO app.role (tenant_id, id, name)
        SELECT '${id}', uuidv7(), 'role ' || n FROM generate_series(1, ${String(ROLES)}) AS n;
      INSERT INTO app.role_grant (tenant_id, id, role_id, permission_key, scope)
        SELECT r.tenant_id, uuidv7(), r.id, 'bulk.r' || n || '.read', 'organization'
        FROM app.role AS r, generate_series(1, ${String(GRANTS)}) AS n
        WHERE r.tenant_id = '${id}' AND r.preset_key IS NULL;
      WITH people AS (
        INSERT INTO app.app_user (id, email, display_name)
          SELECT uuidv7(), uuidv7() || '@example.test', 'Synthetic Person'
          FROM generate_series(1, ${String(MEMBERS)}) RETURNING id
      )
      INSERT INTO app.membership (tenant_id, id, user_id, type)
        SELECT '${id}', uuidv7(), id, 'internal' FROM people;
      WITH members AS (
        SELECT id, row_number() OVER (ORDER BY id) AS n FROM app.membership
        WHERE tenant_id = '${id}'
      ), roles AS (
        SELECT id, row_number() OVER (ORDER BY id) - 1 AS n FROM app.role
        WHERE tenant_id = '${id}' AND preset_key IS NULL
      )
      INSERT INTO app.role_assignment (tenant_id, id, membership_id, role_id, assigned_by)
        SELECT '${id}', uuidv7(), m.id, r.id, 'system:bulk'
        FROM members AS m CROSS JOIN generate_series(0, ${String(HELD - 1)}) AS k
        JOIN roles AS r ON r.n = (m.n + k) % ${String(ROLES)}`);
  }
  await world.superuser.query('ANALYZE');
  const [row] = await world.rows<{ id: string }>(
    `SELECT id FROM app.membership WHERE tenant_id = $1 ORDER BY id OFFSET 2500 LIMIT 1`,
    [tenant.id],
  );
  member = row?.id ?? '';
}, 300_000);
afterAll(async () => {
  await world.close();
});

interface Node {
  'Node Type': string;
  'Relation Name'?: string;
  'Actual Rows'?: number;
  'Actual Loops'?: number;
  'Rows Removed by Filter'?: number;
  'Rows Removed by Join Filter'?: number;
  Plans?: Node[];
}
const nodes = (node: Node): Node[] => [node, ...(node.Plans ?? []).flatMap(nodes)];

/** The statement as the package sends it, with its values. */
const compiled = () =>
  world.inTenant(tenant.id, (tx) =>
    Promise.resolve(memberGrantsQuery(MembershipId.parse(member)).compile(tx)),
  );

describe('the read of all grants of one member', () => {
  it('uses indexes and touches the rows of that member alone', async () => {
    const { sql: text, parameters } = await compiled();
    const client = await world.scratch.connect('app_runtime');
    try {
      await client.query('BEGIN');
      await client.query(`SELECT app.open_tenant_transaction($1, 'system:plan')`, [tenant.id]);
      const { rows } = await client.query<{ 'QUERY PLAN': [{ Plan: Node }] }>(
        `EXPLAIN (ANALYZE, FORMAT JSON) ${text}`,
        [...parameters],
      );
      const all = nodes(rows[0]?.['QUERY PLAN'][0].Plan as Node);
      const found = await client.query(text, [...parameters]);
      await client.query('ROLLBACK');
      expect(found.rows).toHaveLength(HELD * GRANTS);

      const touched = (table: string) =>
        all
          .filter((node) => node['Relation Name'] === table)
          .map((node) => ({
            type: node['Node Type'],
            rows: (node['Actual Rows'] ?? 0) * (node['Actual Loops'] ?? 1),
            each: node['Actual Rows'],
            removed:
              (node['Rows Removed by Filter'] ?? 0) + (node['Rows Removed by Join Filter'] ?? 0),
          }));
      for (const table of ['role_assignment', 'role_grant', 'membership']) {
        const scans = touched(table);
        expect(scans, table).not.toHaveLength(0);
        for (const scan of scans) {
          expect(scan.type, table).toMatch(/^(Index Scan|Index Only Scan|Bitmap Heap Scan)$/);
          expect(scan.removed, table).toBe(0);
        }
      }
      expect(touched('role_assignment')).toMatchObject([{ rows: HELD }]);
      expect(touched('role_grant').map((scan) => scan.rows)).toEqual([HELD * GRANTS]);
      // Looked up by its key, once for each assignment at most.
      expect(touched('membership')).toMatchObject([{ each: 1 }]);
      console.log(
        all
          .filter((node) => node['Relation Name'])
          .map(
            (n) =>
              `${n['Node Type']} ${n['Relation Name'] ?? ''} rows=${String(n['Actual Rows'])} loops=${String(n['Actual Loops'])}`,
          )
          .join('\n'),
      );
    } finally {
      await client.end();
    }
  });
});
