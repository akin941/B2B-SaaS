/**
 * The tables of pg-boss as our migration makes them: what the library prints for the pinned version,
 * less what a migration may not contain. The library itself never creates or changes anything.
 */
import { getConstructionPlans } from 'pg-boss';

export const QUEUE_SCHEMA = 'pgboss';

/**
 * The library's plan as it is, less its lock: `app_owner` may not take a transaction-level advisory
 * lock, and the migration does not have the line either.
 */
export function wholePlanWithoutLock(): string {
  const lock = /\n\s*SELECT pg_advisory_xact_lock\(.*\);/g;
  const plan = getConstructionPlans(QUEUE_SCHEMA);
  if (plan.match(lock)?.length !== 1) throw new Error('The construction plan has not one lock');
  return plan.replace(lock, '');
}

/** Each is taken out, and has to be there exactly once: a plan of another shape needs a review. */
const REMOVED: readonly (readonly [string, RegExp])[] = [
  // The runner has its own transaction and its own lock, and these limits would hold for every
  // later migration in it.
  [
    'begin',
    /^\s*BEGIN;\n\s*SET LOCAL lock_timeout = \d+;\n\s*SET LOCAL idle_in_transaction_session_timeout = \d+;\n\s*SELECT pg_advisory_xact_lock\(.*\);\n/,
  ],
  ['commit', /\n\s*COMMIT;\s*$/],
  // Two partitions named after the day the plan runs. Only `persistQueueStats` writes to them, and
  // it is off: without them the table takes no row at all, and there is nothing that can run out.
  ['partitions by date', /\n\s*DO \$\$\n\s*DECLARE\n\s*d date;[\s\S]*?\n\s*END;\n\s*\$\$\n\s*;\n/],
];

export function constructionPlan(): string {
  const plan = REMOVED.reduce(
    (text, [what, pattern]) => {
      const found = text.match(new RegExp(pattern.source, 'g')) ?? [];
      if (found.length !== 1) throw new Error(`The construction plan has not one part "${what}"`);
      return text.replace(pattern, '\n');
    },
    getConstructionPlans(QUEUE_SCHEMA, { createSchema: false }),
  );
  return plan
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/^[\s;]+/, '')
    .trim();
}
