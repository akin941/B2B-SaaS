/** `pnpm routes:list`: every route and who may call it, for reviewers. */
import type { RouteAccess } from '@aibos/registry';
import { collectRoutes, routePackages } from './routes.ts';

const describe = (access: RouteAccess): string => {
  switch (access.kind) {
    case 'public':
      return `public (${access.reason})`;
    case 'session':
      return 'session';
    case 'tenant':
      return `tenant ${access.permission}`;
  }
};

const routes = collectRoutes(routePackages({ ping: () => Promise.resolve() }));
const rows = routes.map((route) => [route.id, route.method, route.path, describe(route.access)]);
const table = [['ID', 'METHOD', 'PATH', 'ACCESS'], ...rows];
const widths = [0, 1, 2].map((column) => Math.max(...table.map((row) => row[column]?.length ?? 0)));
for (const row of table) {
  console.log(row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join('  '));
}
