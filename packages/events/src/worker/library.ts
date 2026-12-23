/** How the library is run. What is off, and what that means, is listed in README.md. */
export const LIBRARY = {
  schema: 'pgboss',
  // The tables are the migrations': app_queue could not change them either.
  ...{ migrate: false, createSchema: false, reindex: false },
  // It would make a partition per day.
  persistQueueStats: false,
  // Off as well: no schedules, no notes about warnings or processes, no view of other sessions.
  ...{ schedule: false, persistWarnings: false, registerInstance: false, monitorVacuum: false },
  openTelemetry: { enabled: false },
  // Jobs that wait for other jobs are not used, and this look for them cannot be switched off.
  flowIntervalSeconds: 24 * 60 * 60,
} as const;
