/** The table of `pnpm routes:list`: what a reviewer reads about every route. */
import type { RouteAccess, RouteDefinition } from '@aibos/registry';

const described = (access: RouteAccess): string => {
  switch (access.kind) {
    case 'public':
      return `public (${access.reason})`;
    case 'session':
      return 'session';
    case 'tenant':
      return `tenant ${access.permission}`;
  }
};

/** What a reviewer has to see beside the access: a route that no limit of a session counts. */
const uncounted = ({ endsSession }: RouteDefinition): string =>
  endsSession === undefined ? '' : `, not counted (${endsSession.reason})`;

/** Changes nothing although it is no `GET`. */
const reading = ({ reads }: RouteDefinition): string => (reads === true ? ', reads only' : '');

/** A reason is free text: nothing in it may start a line of its own or hide one. */
const oneLine = (text: string): string => text.replaceAll(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ');

const HEADINGS = ['ID', 'METHOD', 'PATH', 'ACCESS', 'NOT A RECORD ID'];

export function routeTable(routes: readonly RouteDefinition[]): string {
  const rows = routes.map((route) => [
    route.id,
    route.method,
    route.path,
    oneLine(described(route.access) + reading(route) + uncounted(route)),
    route.notRecordIds
      .map(({ in: location, field, reason }) => `${location}.${field} (${oneLine(reason)})`)
      .join('; '),
  ]);
  const table = [HEADINGS, ...rows];
  const widths = HEADINGS.map((_, column) =>
    Math.max(...table.map((row) => row[column]?.length ?? 0)),
  );
  return table
    .map((row) =>
      row
        .map((cell, column) => cell.padEnd(widths[column] ?? 0))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}
