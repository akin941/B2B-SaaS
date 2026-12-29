/** `pnpm routes:list`: every route and who may call it, for reviewers. */
import type { Sessions } from '@aibos/identity';
import { routeTable } from './route-table.ts';
import { collectRoutes, routePackages } from './routes.ts';

// Nothing is called: the routes are only read.
const dependencies = { ping: () => Promise.resolve(), sessions: {} as Sessions };
console.log(routeTable(collectRoutes(routePackages(dependencies))));
