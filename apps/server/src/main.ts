/**
 * The one entry of the server: `node apps/server/src/main.ts api|worker|migrate|sync-catalogue|set-entitlement`.
 *
 * An error that nobody handles ends the process. The handler below only writes it through the log,
 * without its message, and ends the process itself; none may be added that lets it live. No
 * `unhandledRejection` handler is added: the one listener of packages/db keeps to its own queries
 * (packages/db/README.md).
 */
import { CatalogueError } from '@aibos/authz';
import { ConfigError } from '@aibos/config';
import { AppError } from '@aibos/contracts';
import { AllowedRoleSettingsError, DbCheckError, DbConfigError } from '@aibos/db/bootstrap';
import { MigrationError } from '@aibos/db/migrate';
import { WorkerStartError } from '@aibos/events/worker';
import { AuthConfigError } from '@aibos/identity';
import { startApi } from './api.ts';
import { endOnUncaught } from './logging.ts';
import { migrate } from './migrate.ts';
import { setEntitlementMode, UsageError } from './set-entitlement.ts';
import { syncCatalogueMode } from './sync-catalogue.ts';
import { runWorker } from './worker.ts';

endOnUncaught();

const EXIT = { failed: 1, usage: 2 };

const say = (line: string) => {
  process.stderr.write(`server: ${line}\n`);
};

/** Messages that are written to hold no secret, host or value. Of the others: the kind alone. */
const SAFE = [
  ConfigError,
  AuthConfigError,
  DbConfigError,
  DbCheckError,
  AllowedRoleSettingsError,
  MigrationError,
  CatalogueError,
  WorkerStartError,
  UsageError,
];

function reason(error: unknown): string {
  // A code of ours, and names of fields and reasons: never what was given.
  if (error instanceof AppError) return `${error.code} ${JSON.stringify(error.params ?? {})}`;
  if (SAFE.some((kind) => error instanceof kind)) return (error as Error).message;
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  return [name, code].filter((part) => typeof part === 'string').join(' ') || 'unknown error';
}

interface Service {
  readonly closeLimitMs: number;
  close(): Promise<void>;
}

/** Ends the service at the first signal, and the process if that takes too long. */
function stopOnSignal(service: Service, unfinished: string): void {
  let stopping = false;
  const stop = () => {
    // A second signal, of either kind, ends the process at once.
    if (stopping) process.exit(EXIT.failed);
    stopping = true;
    say('stopping');
    // What never ends must not keep the process for good.
    setTimeout(() => {
      say(`${unfinished} did not finish in time`);
      process.exit(EXIT.failed);
    }, service.closeLimitMs).unref();
    service.close().then(
      () => {
        say('stopped');
      },
      (error: unknown) => {
        say(`stopping failed: ${reason(error)}`);
        process.exit(EXIT.failed);
      },
    );
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

// Each says that it runs after the handlers are there: whoever reads the line may send a signal.

async function api(): Promise<void> {
  const server = await startApi(process.env);
  stopOnSignal(server, 'running requests');
  say(`listening on port ${String(server.port)}`);
}

async function worker(): Promise<void> {
  const service = await runWorker(process.env);
  stopOnSignal(service, 'running jobs');
  say(`working for ${String(service.consumers)} consumer(s)`);
}

const [mode, ...rest] = process.argv.slice(2);
try {
  if (rest.length === 0 && mode === 'api') await api();
  else if (mode === 'set-entitlement') await setEntitlementMode(process.env, rest, say);
  else if (rest.length === 0 && mode === 'migrate') await migrate(process.env, say);
  else if (rest.length === 0 && mode === 'sync-catalogue') {
    await syncCatalogueMode(process.env, say);
  } else if (rest.length === 0 && mode === 'worker') await worker();
  else {
    say('usage: main.ts api|worker|migrate|sync-catalogue|set-entitlement');
    process.exitCode = EXIT.usage;
  }
} catch (error) {
  say(`${String(mode)} failed: ${reason(error)}`);
  process.exitCode = error instanceof UsageError ? EXIT.usage : EXIT.failed;
}
