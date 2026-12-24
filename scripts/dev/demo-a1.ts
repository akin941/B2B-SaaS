/**
 * `pnpm db:reset && pnpm db:up && pnpm demo:a1`: the demonstration of increment A1, on the local
 * Compose database and on nothing else. It migrates and seeds an empty database, starts the API and
 * a worker, and then acts as an HTTP client. Each step says what was expected and what happened; a
 * difference ends the run with exit code 1. No password and no cookie is printed.
 *
 * Which Compose project: `COMPOSE_PROJECT_NAME`, by default that of compose.dev.yml.
 *
 * The API is the server's own, with two differences that the output says: a policy that allows
 * everything (until A2 nobody may write, and a refusal by permission would hide what the tenant
 * boundary does) and one route that publishes the demo's event.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
// The scripts have no `node_modules` of their own: zod is the server's, by the entry whose types
// (`index.d.cts`) are the ones that the packages are checked against.
import { z } from '../../apps/server/node_modules/zod/index.cjs';
import { startApi } from '../../apps/server/src/api.ts';
import { collectRoutes, routePackages } from '../../apps/server/src/routes.ts';
import { newId } from '../../packages/contracts/src/index.ts';
import { publishEvent } from '../../packages/events/src/index.ts';
import { defineRoute } from '../../packages/registry/src/index.ts';
import { CONSUMER, EFFECT, EffectRequested } from './demo-a1-parts.ts';

const root = resolve(import.meta.dirname, '../..');
const composeDirectory = resolve(root, 'infra/compose');
const composeFile = resolve(composeDirectory, 'compose.dev.yml');
const secretFile = (name: string) => resolve(composeDirectory, '.secrets', name);

/** A step that did not go as expected, or a database that the demo must not touch. */
class DemoError extends Error {
  override readonly name = 'DemoError';
}

const say = (line = '') => {
  process.stdout.write(`${line}\n`);
};
const step = (title: string) => {
  say();
  say(`== ${title}`);
};
function check(what: string, expected: unknown, observed: unknown): void {
  const [want, got] = [JSON.stringify(expected), JSON.stringify(observed)];
  say(`  ${what}`);
  say(`    beklenen: ${want}`);
  say(`    gözlenen: ${got}${want === got ? '' : '   <-- FARKLI'}`);
  if (want !== got) throw new DemoError(`"${what}" beklendiği gibi değil`);
}

// -------------------------------------------------------------------------------------------------
// Where it may run

/** As Compose reads them: the shell wins over infra/compose/.env. */
function environment(): Record<string, string | undefined> {
  const file = resolve(composeDirectory, '.env');
  return { ...(existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {}), ...process.env };
}

const env = environment();
const LOOPBACK = ['127.0.0.1', 'localhost', '::1'];
const host = env['AIBOS_DB_HOST'] ?? '127.0.0.1';
const dbPort = env['AIBOS_DB_PORT'] ?? '55432';
const poolerPort = env['AIBOS_POOLER_PORT'] ?? '56432';
const project =
  env['COMPOSE_PROJECT_NAME'] ||
  (/^name:\s*(\S+)/m.exec(readFileSync(composeFile, 'utf8'))?.[1] ?? '');

const compose = (args: string[], input = ''): string =>
  execFileSync('docker', ['compose', '-p', project, '-f', composeFile, ...args], {
    ...{ encoding: 'utf8', input, env, stdio: ['pipe', 'pipe', 'pipe'] },
  });

function assertLocal(): void {
  if (!LOOPBACK.includes(host)) {
    throw new DemoError(`yalnız loopback: AIBOS_DB_HOST "${host}" reddedildi`);
  }
  if (!/-(dev|ci)$/.test(project)) {
    throw new DemoError(`Compose proje adı -dev veya -ci ile bitmeli: "${project}" reddedildi`);
  }
  const docker = env['DOCKER_HOST'];
  if (docker !== undefined && docker !== '' && !docker.startsWith('unix://')) {
    throw new DemoError('DOCKER_HOST yerel bir soket değil');
  }
  // The ports that the API and the worker connect to are those of this project's containers.
  for (const [service, inside, port] of [
    ['postgres', '5432', dbPort],
    ['pooler', '6432', poolerPort],
  ] as const) {
    const published = compose(['port', service, inside]).trim();
    if (published !== `127.0.0.1:${port}`) {
      throw new DemoError(`${service} bu projede 127.0.0.1:${port} üzerinde değil`);
    }
  }
}

/** As the database administrator, inside the container: what a person at the console would do. */
const sql = (statement: string): string =>
  compose([
    ...['exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', 'aibos'],
    ...['-v', 'ON_ERROR_STOP=1', '-qAtc', statement],
  ]).trim();

/** Logged in as an application role, over the container's network with that role's password. */
function sqlAs(role: 'app_runtime', statement: string): { out: string; error: string } {
  const script =
    'PGPASSWORD="$(cat)" psql -w -h "$(hostname -i)" -U "$1" -d aibos ' +
    '-v ON_ERROR_STOP=1 -qAtc "$2"';
  const password = readFileSync(secretFile(`${role}_password`), 'utf8');
  try {
    const args = ['exec', '-T', 'postgres', 'sh', '-c', script, 'sh', role, statement];
    return { out: compose(args, password).trim(), error: '' };
  } catch (error) {
    const { stdout, stderr } = error as { stdout: string; stderr: string };
    return { out: stdout.trim(), error: stderr.trim() };
  }
}

/** Anything at all is refused: the demo changes memberships and nodes, and starts from nothing. */
function assertEmpty(): void {
  const tables = sql(
    `SELECT format('%I.%I', schemaname, tablename) FROM pg_tables
     WHERE schemaname IN ('app', 'auth') OR (schemaname = 'pgboss' AND tablename = 'job')`,
  )
    .split('\n')
    .filter(Boolean);
  const used = tables.filter((table) => sql(`SELECT EXISTS (SELECT FROM ${table})`) === 't');
  if (used.length > 0) {
    throw new DemoError(
      `veritabanı boş değil (${used.join(', ')}). Demo yalnız boş veritabanında koşar: ` +
        'pnpm db:reset && pnpm db:up',
    );
  }
}

const run = (script: string) => {
  execFileSync(process.execPath, [resolve(root, script)], { env, stdio: 'pipe' });
};

// -------------------------------------------------------------------------------------------------
// The client

const ORIGIN = 'http://localhost:3000';
let base = '';

/** One person's browser: the cookie stays here and is never printed. */
function client() {
  let cookie = '';
  return async (method: string, path: string, body?: object) => {
    const reply = await fetch(`${base}${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        ...(cookie && { cookie }),
        ...(body && { 'content-type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    const set = reply.headers.getSetCookie()[0];
    if (set) cookie = set.split(';')[0] ?? '';
    const text = await reply.text();
    const json = JSON.parse(text) as Record<string, unknown>;
    const error = json['error'] as { code: string } | undefined;
    return { status: reply.status, code: error?.code, json };
  };
}
type Client = ReturnType<typeof client>;

interface Session {
  person: { displayName: string; email: string };
  memberships: { id: string; tenant: { name: string; slug: string } }[];
  activeMembershipId: string | null;
}
interface Node {
  id: string;
  name: string;
  type: string;
  parentId: string | null;
  version: number;
}

async function signIn(email: string): Promise<{ as: Client; session: Session }> {
  const file = secretFile('fixture-users.json');
  const passwords = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
  const as = client();
  const reply = await as('POST', '/api/v1/session', { email, password: passwords[email] });
  check(`${email} giriş yapar`, 200, reply.status);
  return { as, session: reply.json as unknown as Session };
}

async function choose(as: Client, session: Session, slug: string): Promise<string> {
  const membership = session.memberships.find(({ tenant }) => tenant.slug === slug);
  if (!membership) throw new DemoError(`${slug} üyeliği yok`);
  const reply = await as('PUT', '/api/v1/session/active-tenant', { membershipId: membership.id });
  check(`aktif tenant ${slug} seçilir`, 200, reply.status);
  return membership.id;
}

const tree = async (as: Client): Promise<Node[]> =>
  (await as('GET', '/api/v1/organization/tree')).json['nodes'] as Node[];

function printTree(nodes: readonly Node[], parent: string | null = null, depth = 2): void {
  for (const node of nodes.filter(({ parentId }) => parentId === parent)) {
    say(`${'  '.repeat(depth)}- ${node.name} (${node.type})`);
    printTree(nodes, node.id, depth + 1);
  }
}

const named = (nodes: readonly Node[], name: string): Node => {
  const found = nodes.find((node) => node.name === name);
  if (!found) throw new DemoError(`düğüm yok: ${name}`);
  return found;
};

// -------------------------------------------------------------------------------------------------
// The worker

async function startDemoWorker(): Promise<ChildProcess> {
  const child = spawn(process.execPath, [resolve(import.meta.dirname, 'demo-a1-worker.ts')], {
    env: {
      PATH: env['PATH'] ?? '',
      // Straight to PostgreSQL: the job library needs a session of its own.
      ...{ DB_HOST: '127.0.0.1', DB_PORT: dbPort, DB_NAME: 'aibos' },
      ...{ DB_USER: 'app_runtime', DB_PASSWORD_FILE: secretFile('app_runtime_password') },
      DB_QUEUE_PASSWORD_FILE: secretFile('app_queue_password'),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((ready, failed) => {
    child.stdout.once('data', () => {
      ready();
    });
    child.once('exit', () => {
      failed(new DemoError('worker başlamadı'));
    });
  });
  return child;
}

/** The states of the jobs of the demo's queue, once `count` of them are done. */
async function jobs(count: number): Promise<string[]> {
  const until = Date.now() + 30_000;
  for (;;) {
    const states = sql(`SELECT state FROM pgboss.job WHERE name = '${CONSUMER}'`).split('\n');
    const done = states.filter((state) => state === 'completed').length;
    if (done >= count || Date.now() > until) return states.filter(Boolean);
    await new Promise((wake) => setTimeout(wake, 500));
  }
}

// -------------------------------------------------------------------------------------------------

const publishRoute = defineRoute({
  id: 'demo.effect.publish',
  method: 'POST',
  path: '/api/v1/demo/effects',
  access: { kind: 'tenant', permission: 'demo.effect.publish' },
  body: z.strictObject({ parentId: z.uuid() }),
  resourceIds: [{ in: 'body', field: 'parentId' }],
  response: z.strictObject({ published: z.literal(true) }),
  handler: async ({ input, ctx, db }) => {
    await db.withTenantTx(ctx, (tx) => publishEvent(tx, ctx, EffectRequested, input.body));
    return { published: true as const };
  },
});

async function demonstrate(): Promise<void> {
  step('Hazırlık: yalnız yerel ve boş veritabanı');
  assertLocal();
  say(`  Compose projesi: ${project}; veritabanı yalnız 127.0.0.1 üzerinde`);
  assertEmpty();
  run('packages/db/src/migrate/cli.ts');
  assertEmpty();
  run('scripts/dev/seed.ts');
  say('  migration uygulandı; iki sentetik tenant yüklendi (parolalar yazdırılmaz)');
  // In a real module a migration makes the queue of its consumer; the demo ships none.
  sql(`SET ROLE app_owner;
       SELECT app.create_event_consumer('${CONSUMER}', '${EffectRequested.type}')
       WHERE NOT EXISTS (SELECT FROM pgboss.queue WHERE name = '${CONSUMER}')`);

  const api = await startApi(
    {
      ...{ DB_HOST: '127.0.0.1', DB_PORT: poolerPort, DB_NAME: 'aibos' },
      ...{ DB_USER: 'app_runtime', DB_PASSWORD_FILE: secretFile('app_runtime_password') },
      DB_AUTH_PASSWORD_FILE: secretFile('app_auth_password'),
      ...{ AUTH_SECRET_FILE: secretFile('auth_secret'), AUTH_ORIGIN: ORIGIN },
      ...{ AUTH_ALLOW_INSECURE_LOOPBACK: 'true', HTTP_HOST: '127.0.0.1', HTTP_PORT: '0' },
    },
    {
      // The demonstration prints its own lines; the server's log is not part of it.
      log: () => undefined,
      routes: (dependencies) => [...collectRoutes(routePackages(dependencies)), publishRoute],
      ports: () => ({
        policy: {
          assertServes: () => undefined,
          authorize: () => Promise.resolve({ allowed: true, reason: 'demo' }),
        },
      }),
    },
  );
  base = `http://127.0.0.1:${String(api.port)}`;
  say('  API başladı. İki farkla: her yetkiye izin veren test politikası (A2 gelene kadar');
  say('  kimsenin yazma izni yok; yetki reddi tenant sınırını gizlerdi) ve demo olayını');
  say('  yayınlayan tek bir route. İsteği reddedebilecek tek şey tenant ayrımıdır.');

  let worker: ChildProcess | undefined;
  try {
    step('1. İki tenantın birer kullanıcısı: kişi, aktif tenant, organizasyon ağacı');
    const people = [];
    for (const slug of ['acme-demo', 'borea-demo']) {
      const { as, session } = await signIn(`manager@${slug}.example`);
      await choose(as, session, slug);
      const view = (await as('GET', '/api/v1/session')).json as unknown as Session;
      const active = view.memberships.find(({ id }) => id === view.activeMembershipId);
      const tenant = (await as('GET', '/api/v1/tenant')).json;
      say(`  kişi: ${view.person.displayName}; aktif tenant: ${String(tenant['name'])}`);
      check('aktif tenant seçilen tenanttır', slug, active?.tenant.slug);
      const nodes = await tree(as);
      printTree(nodes);
      people.push({ as, nodes });
    }
    const [a, b] = people;
    if (!a || !b) throw new DemoError('iki kullanıcı yok');
    const ids = (nodes: readonly Node[]) => new Set(nodes.map(({ id }) => id));
    const shared = [...ids(a.nodes)].filter((id) => ids(b.nodes).has(id));
    check('iki ağaçta ortak düğüm yok', 0, shared.length);

    step("2. A'nın oturumuyla B'nin düğümü istenir");
    const theirs = named(b.nodes, 'Cedar Ekibi');
    const rename = (id: string) =>
      a.as('PATCH', `/api/v1/organization/nodes/${id}`, { expectedVersion: 1, name: 'Ele geçti' });
    const foreign = await rename(theirs.id);
    check('B düğümünü değiştirme', [404, 'NOT_FOUND'], [foreign.status, foreign.code]);
    const unknown = await rename(newId());
    check(
      'hiç olmayan kimlik aynı cevabı alır',
      [404, 'NOT_FOUND'],
      [unknown.status, unknown.code],
    );
    const after = named(await tree(b.as), 'Cedar Ekibi');
    check("B'nin düğümü değişmedi (ad, sürüm)", [theirs.name, 1], [after.name, after.version]);
    const own = await rename(named(a.nodes, 'Atlas Ekibi').id);
    check('kontrol: A kendi düğümünü aynı istekle değiştirir', 200, own.status);

    step('3. İki üyeliği olan kişi tenant değiştirir');
    const both = await signIn('shared@example.org');
    check('üyelik sayısı', 2, both.session.memberships.length);
    let membershipId = '';
    for (const [slug, mine] of [
      ['acme-demo', a],
      ['borea-demo', b],
    ] as const) {
      membershipId = await choose(both.as, both.session, slug);
      const seen = ids(await tree(both.as));
      check(
        `ağaç yalnız ${slug} düğümleri`,
        [true, mine.nodes.length],
        [mine.nodes.every(({ id }) => seen.has(id)), seen.size],
      );
    }

    step('4. Üyelik pasife alınır, aynı cookie ile istek tekrarlanır');
    check('önce', 200, (await both.as('GET', '/api/v1/tenant')).status);
    // No route does this yet: the administrator does it in the database.
    sql(`UPDATE app.membership SET status = 'inactive', version = version + 1
         WHERE id = '${z.uuid().parse(membershipId)}'`);
    say('  (borea-demo üyeliği veritabanında pasife alındı; henüz bunu yapan bir route yok)');
    const refused = await both.as('GET', '/api/v1/tenant');
    check('sonra', [403, 'FORBIDDEN'], [refused.status, refused.code]);

    step('5. Bir olay yayınlanır, worker işler, aynı olay yeniden teslim edilir');
    worker = await startDemoWorker();
    const parentId = named(a.nodes, 'Destek').id;
    const published = await a.as('POST', '/api/v1/demo/effects', { parentId });
    check('olay yayınlandı', 200, published.status);
    const effects = async () => (await tree(a.as)).filter((n) => n.name.startsWith(EFFECT)).length;
    check('worker işi tamamlar', ['completed'], await jobs(1));
    check('etki sayısı', 1, await effects());
    // The same job data, so the same event id, put on the queue again.
    sql(`INSERT INTO pgboss.job (name, data, retry_limit, retry_delay, dead_letter)
         SELECT q.name, j.data, q.retry_limit, q.retry_delay, q.dead_letter
         FROM pgboss.job j JOIN pgboss.queue q ON q.name = j.name WHERE j.name = '${CONSUMER}'`);
    check('ikinci teslim de tamamlanır', ['completed', 'completed'], await jobs(2));
    check('etki sayısı hâlâ', 1, await effects());

    step('6. app_runtime rolüyle audit olayı silinmeye çalışılır');
    const [acme] = sql("SELECT id FROM app.tenant WHERE slug = 'acme-demo'").split('\n');
    const count = () => sql('SELECT count(*) FROM app.audit_event');
    const before = count();
    const attempt = sqlAs(
      'app_runtime',
      `BEGIN; SET LOCAL app.tenant_id = '${z.uuid().parse(acme)}';
       SELECT count(*) FROM app.audit_event; DELETE FROM app.audit_event;`,
    );
    check('rol kendi tenantının olaylarını görür', true, Number(attempt.out) > 0);
    check(
      'silme reddedilir',
      'ERROR:  permission denied for table audit_event',
      attempt.error.split('\n')[0],
    );
    check('olay sayısı değişmedi', before, count());

    say();
    say('Demo A1 tamamlandı: bütün adımlar beklendiği gibi.');
  } finally {
    worker?.kill('SIGTERM');
    await api.close();
  }
}

try {
  await demonstrate();
} catch (error) {
  // The message only: a driver error object may carry statements and values.
  console.error(`demo:a1: başarısız: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exitCode = 1;
}
