/**
 * The route manifest. An explicit list of packages, not of routes, until the module registry
 * discovers them (ADR-0017, A3-01).
 */
import type { PermissionKey } from '@aibos/authz';
import { organizationRoutes } from '@aibos/organization';
import type { Sessions } from '@aibos/identity';
import type { RouteDefinition } from '@aibos/registry';
import { healthRoutes } from './http/health.ts';
import type { Log } from './logging.ts';
import { sessionRoutes } from './routes/session.ts';

/** What the routes of the packages need. */
export interface RouteDependencies {
  readonly ping: () => Promise<void>;
  readonly sessions: Sessions;
  readonly log?: Log;
}

export const routePackages = ({
  ping,
  sessions,
  log,
}: RouteDependencies): readonly (readonly RouteDefinition[])[] => [
  healthRoutes({ ping, ...(log && { log }) }),
  sessionRoutes(sessions),
  organizationRoutes(),
];

export const collectRoutes = (
  packages: readonly (readonly RouteDefinition[])[],
): readonly RouteDefinition[] => packages.flat();

/** INTERIM, deleted with `createInterimPolicy` by A2-03. Read permissions only. */
export const INTERIM_MEMBER_PERMISSIONS: readonly PermissionKey[] = [
  'organization.node.read',
  'platform.tenant.read',
];
