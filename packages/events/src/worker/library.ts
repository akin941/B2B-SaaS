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
  // More waiting jobs in one queue than this are a warning in the log, once a minute. A consumer does
  // one job at a time, tens in a second: a hundred that wait are a few seconds of work, and mean that
  // it cannot keep up or is not there. The library's own number, 10,000, would come days too late.
  warningQueueSize: 100,
  // Jobs that wait for other jobs are not used, and this look for them cannot be switched off.
  flowIntervalSeconds: 24 * 60 * 60,
} as const;
