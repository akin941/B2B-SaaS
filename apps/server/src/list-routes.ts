/** `pnpm routes:list`: every route and who may call it, for reviewers. */
import { routeTable } from './route-table.ts';
import { collectRoutes, routePackages } from './routes.ts';

console.log(routeTable(collectRoutes(routePackages({ ping: () => Promise.resolve() }))));
