/**
 * Stands for behaviour-database.ts while the cases are only listed: a catalog with the tables that
 * have a row factory, the tenant root keyed by its tenant column alone. No query is run.
 */
import { ALLOWLIST } from '../../../src/leak-gate/allowlist.ts';
import { rowFactories } from '../../../src/leak-gate/rows.ts';
import '../row-factories.ts';

const ROOT = 'app.tenant';

const tenantTables = [...rowFactories.keys()].map((table) => {
  const [schema = '', name = ''] = table.split('.');
  const entry = ALLOWLIST.find((item) => 'object' in item && item.object === table);
  const auth = entry && 'privileges' in entry ? entry.privileges.app_auth : [];
  return { schema, name, tenantColumn: table === ROOT ? 'id' : 'tenant_id', auth };
});

export const createTemplate = () => Promise.resolve({ drop: () => Promise.resolve() });

export const openCopy = () =>
  Promise.resolve({
    audit: () => Promise.resolve({ tenantTables }),
    owner: {
      query: (_: string, [table = '']: string[]) =>
        Promise.resolve({ rows: table === '"app"."tenant"' ? [] : [{ name: 'id' }] }),
    },
    dispose: () => Promise.resolve(),
  });
