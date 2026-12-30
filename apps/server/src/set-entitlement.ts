/**
 * `set-entitlement` mode: the operator grants a module to one tenant, or changes the grant. As the
 * owner of the schema, with the secret of the migrations: no application role writes a licence.
 * Without `--apply` it is a dry run: it does everything, shows before and after, and rolls back.
 */
import { loadConfig } from '@aibos/config';
import { withOperatorTransaction } from '@aibos/db/migrate';
import { setEntitlement, type Entitlement, type NewEntitlement } from '@aibos/platform';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { MigrateEnv } from './config.ts';

export const USAGE =
  'main.ts set-entitlement --tenant <id> --module <key> [--valid-from <time>] ' +
  "--valid-to <time|none> --limits '<json>' --expected-version <number|none> [--apply]";

/** Its message names options, never what was given to them. */
export class UsageError extends Error {
  override readonly name = 'UsageError';
}

const OPTIONS = {
  tenant: { type: 'string' },
  module: { type: 'string' },
  'valid-from': { type: 'string' },
  'valid-to': { type: 'string' },
  limits: { type: 'string' },
  'expected-version': { type: 'string' },
  apply: { type: 'boolean' },
} as const;

/** With an offset or `Z`: a time without one is another moment on another machine. */
const time = z.iso.datetime({ offset: true }).transform((text) => new Date(text));

const Arguments = z.object({
  tenant: z.uuid(),
  module: z.string(),
  'valid-from': time.optional(),
  'valid-to': z.union([z.literal('none').transform(() => null), time]),
  limits: z.string().transform((text, context): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      context.addIssue({ code: 'custom', message: 'no JSON' });
      return z.NEVER;
    }
  }),
  'expected-version': z.union([
    z.literal('none').transform(() => null),
    z
      .string()
      .regex(/^[1-9]\d*$/)
      .transform(Number),
  ]),
  apply: z.boolean().default(false),
});

/** @throws UsageError */
export function parseArguments(args: readonly string[]): {
  readonly tenantId: string;
  readonly input: NewEntitlement;
  readonly apply: boolean;
} {
  let values: unknown;
  try {
    ({ values } = parseArgs({ args: [...args], options: OPTIONS }));
  } catch {
    throw new UsageError(`usage: ${USAGE}`);
  }
  const parsed = Arguments.safeParse(values);
  if (!parsed.success) {
    const wrong = [...new Set(parsed.error.issues.map(({ path }) => `--${String(path[0])}`))];
    throw new UsageError(`missing or wrong: ${wrong.join(', ')}; usage: ${USAGE}`);
  }
  const { data } = parsed;
  return {
    // What each value may be is judged by the write itself.
    tenantId: data.tenant,
    input: {
      moduleKey: data.module,
      ...(data['valid-from'] && { validFrom: data['valid-from'] }),
      validTo: data['valid-to'],
      limits: data.limits as NewEntitlement['limits'],
      expectedVersion: data['expected-version'],
    },
    apply: data.apply,
  };
}

const shown = (entitlement: Entitlement | null) =>
  entitlement === null
    ? 'none'
    : `from ${entitlement.validFrom.toISOString()} to ` +
      `${entitlement.validTo?.toISOString() ?? 'no end'}, limits ` +
      `${JSON.stringify(entitlement.limits)}, version ${String(entitlement.version)}`;

/** Thrown to undo a dry run. */
class DryRun extends Error {}

export async function setEntitlementMode(
  env: Readonly<Record<string, string | undefined>>,
  args: readonly string[],
  log: (line: string) => void,
): Promise<void> {
  const { tenantId, input, apply } = parseArguments(args);
  const config = loadConfig(MigrateEnv, env);
  const connection = {
    host: config.DB_HOST,
    port: config.DB_PORT,
    database: config.DB_NAME,
    user: config.DB_OWNER_USER,
    password: config.DB_OWNER_PASSWORD.reveal(),
  };
  const lines: string[] = [];
  await withOperatorTransaction(connection, tenantId, async (tx) => {
    const { before, after } = await setEntitlement(tx, input);
    lines.push(
      `tenant ${tx.tenantId}, module ${after.moduleKey}`,
      `before: ${shown(before)}`,
      `after: ${shown(after)}`,
    );
    if (!apply) throw new DryRun();
  }).catch((error: unknown) => {
    if (!(error instanceof DryRun)) throw error;
  });
  // After the commit or the rollback: what is printed has happened.
  for (const line of lines) log(line);
  log(apply ? 'written' : 'dry run: nothing was written; add --apply to write it');
}
