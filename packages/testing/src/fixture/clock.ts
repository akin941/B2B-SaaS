/** The single fixed instant of the fixture. Every date in the data set is relative to it. */
export const FIXTURE_NOW = '2026-03-18T09:00:00.000Z';

const DAY_MS = 86_400_000;

export function fixtureClock(): { now(): Date } {
  return { now: () => new Date(FIXTURE_NOW) };
}

/** UTC instant `days` days from FIXTURE_NOW. */
export function instantFromNow(days: number): string {
  return new Date(Date.parse(FIXTURE_NOW) + days * DAY_MS).toISOString();
}

/** Business date (YYYY-MM-DD) `days` days from FIXTURE_NOW's UTC date. */
export function dateFromNow(days: number): string {
  return instantFromNow(days).slice(0, 10);
}
