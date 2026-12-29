/**
 * The tenant context on a reused server connection, through the real PgBouncer in transaction
 * mode; and the same observer on the mistake it exists for, a session-level setting.
 */
import type { ScratchDb } from '@aibos/db/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runPolicyBehaviour } from '../../src/leak-gate/behaviour.ts';
import { NoReuseError, runPoolerReuse } from '../../src/leak-gate/pooler.ts';
import { applicationOr } from './application.ts';
import { createTemplate, openCopy, transactions, type Copy } from './behaviour-database.ts';

let template: ScratchDb;
let copy: Copy;
let subject: Pick<Parameters<typeof runPoolerReuse>[0], 'tables' | 'tenants'>;

beforeAll(async () => {
  template = await createTemplate();
  copy = await openCopy(template);
  // Leaves rows of both tenants in every table.
  const options = await copy.options();
  expect((await runPolicyBehaviour(options)).findings).toEqual([]);
  subject = { tables: options.tables, tenants: options.tenants };
});

afterAll(async () => {
  await copy.dispose();
  await template.drop();
});

const checks = (findings: { check: string }[]) => [...new Set(findings.map((f) => f.check))].sort();

describe('connection reuse', () => {
  // The transactions without a context are raw: `withTenantTx` has none.
  it('leaves no context behind through withTenantTx and the pooler', async () => {
    const client = async () =>
      applicationOr(
        await copy.application({ via: 'pooler', poolSize: 1 }),
        transactions(await copy.connect('app_runtime', 'pooler')),
      );
    const clients = [await client(), await client()] as const;
    const { pid, steps, findings } = await runPoolerReuse({ clients, ...subject });
    console.log(steps.join('\n'));
    expect(pid).toBeGreaterThan(0);
    expect(findings).toEqual([]);
  });

  it('leaves no context behind through the pooler', async () => {
    const clients = [
      transactions(await copy.connect('app_runtime', 'pooler')),
      transactions(await copy.connect('app_runtime', 'pooler')),
    ] as const;
    const { pid, steps, findings } = await runPoolerReuse({ clients, ...subject });
    console.log(steps.join('\n'));
    expect(pid).toBeGreaterThan(0);
    expect(findings).toEqual([]);
  });

  it('leaves none behind on a plain reused connection either: SET LOCAL ends by itself', async () => {
    const shared = transactions(await copy.connect('app_runtime'));
    const { findings } = await runPoolerReuse({ clients: [shared, shared], ...subject });
    expect(findings).toEqual([]);
  });

  // What a pooler without `server_reset_query_always` would do: one connection, no reset.
  it('reports a session-level setting that stays on the connection', async () => {
    const client = await copy.connect('app_runtime');
    const shared = transactions(client, { sessionLevel: true });
    const { steps, findings } = await runPoolerReuse({ clients: [shared, shared], ...subject });
    console.log(steps.join('\n'));
    expect(checks(findings)).toEqual(['bad-context', 'no-context-select']);
  });

  // The setting of infra/compose/pgbouncer/pgbouncer.ini that makes the mistake harmless here.
  // It is a second line of defence: another pooler may not have it.
  it('has a session-level setting wiped by this pooler', async () => {
    const clients = [
      transactions(await copy.connect('app_runtime', 'pooler'), { sessionLevel: true }),
      transactions(await copy.connect('app_runtime', 'pooler'), { sessionLevel: true }),
    ] as const;
    expect((await runPoolerReuse({ clients, ...subject })).findings).toEqual([]);
  });

  it('fails when no connection served two tenants', async () => {
    const clients = [
      transactions(await copy.connect('app_runtime')),
      transactions(await copy.connect('app_runtime')),
    ] as const;
    await expect(runPoolerReuse({ clients, ...subject, attempts: 3 })).rejects.toThrow(
      NoReuseError,
    );
  });

  it('fails when a tenant sees none of its own rows', async () => {
    const shared = transactions(await copy.connect('app_auth'));
    await expect(runPoolerReuse({ clients: [shared, shared], ...subject })).rejects.toThrow(
      'permission denied',
    );
    const run = transactions(await copy.connect('app_runtime'));
    const { findings } = await runPoolerReuse({
      ...subject,
      clients: [run, run],
      tenants: ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'],
    });
    expect(checks(findings)).toEqual(['own-visible']);
  });
});
