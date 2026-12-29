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
import { z } from 'zod';
import { startApi } from '../../apps/server/src/api.ts';
import { collectRoutes, routePackages } from '../../apps/server/src/routes.ts';
import { definePermissions } from '../../packages/authz/src/index.ts';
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

// What may be run against: the rule of `assertScratchAllowed` (packages/db/src/test-support), which
// a script may not import (.dependency-cruiser.cjs). A change there belongs here too. In addition,
// Docker itself must be on this machine: the statements below run through it.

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

const docker = (args: string[], input = ''): string =>
  execFileSync('docker', args, {
    ...{ encoding: 'utf8', input, env, stdio: ['pipe', 'pipe', 'pipe'] },
  });
const compose = (args: string[], input = ''): string =>
  docker(['compose', '-p', project, '-f', composeFile, ...args], input);

const NOT_RUNNING = 'veritabanı çalışmıyor veya Docker yok: önce pnpm db:up';

/** Runs a Docker command that only asks something; a failure of it says what to do. */
function asked(command: () => string): string {
  try {
    return command().trim();
  } catch {
    throw new DemoError(NOT_RUNNING);
  }
}

/** Refuses a Docker daemon that is not on this machine, however it was chosen. */
function assertLocalDocker(): void {
  const host = env['DOCKER_HOST'] ?? '';
  if (host !== '') {
    if (!host.startsWith('unix://')) throw new DemoError('DOCKER_HOST yerel bir soket değil');
    return;
  }
  const chosen = env['DOCKER_CONTEXT'] ?? '';
  if (chosen !== '' && chosen !== 'default') {
    throw new DemoError(`DOCKER_CONTEXT "${chosen}" reddedildi: yalnız yerel Docker`);
  }
  // The context that `docker context use` left behind.
  const format = '{{.Endpoints.docker.Host}}';
  const endpoint = asked(() => docker(['context', 'inspect', '--format', format]));
  if (!endpoint.startsWith('unix://')) {
    throw new DemoError(`seçili Docker context yerel bir soket değil (${endpoint})`);
  }
}

function assertLocal(): void {
  if (!LOOPBACK.includes(host)) {
    throw new DemoError(`yalnız loopback: AIBOS_DB_HOST "${host}" reddedildi`);
  }
  if (!/-(dev|ci)$/.test(project)) {
    throw new DemoError(`Compose proje adı -dev veya -ci ile bitmeli: "${project}" reddedildi`);
  }
  assertLocalDocker();
  // The ports that the API and the worker connect to are those of this project's containers.
  for (const [service, inside, port] of [
    ['postgres', '5432', dbPort],
    ['pooler', '6432', poolerPort],
  ] as const) {
    const published = asked(() => compose(['port', service, inside]));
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
     WHERE (schemaname IN ('app', 'auth') OR (schemaname = 'pgboss' AND tablename = 'job'))
       -- The catalogue of the code: no data of anybody's.
       AND tablename NOT IN ('module', 'permission')`,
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
// What an answer means

const OK = '200 (kabul edildi)';
const MEANINGS: Readonly<Record<string, string>> = {
  FORBIDDEN: 'izin yok',
  NOT_FOUND: 'böyle bir kayıt yok',
  UNAUTHENTICATED: 'oturum yok',
};

function outcome({ status, code }: { status: number; code: string | undefined }): string {
  if (status === 200) return OK;
  return `${String(status)} (${MEANINGS[code ?? ''] ?? code ?? 'bilinmeyen'})`;
}
const NOT_FOUND = outcome({ status: 404, code: 'NOT_FOUND' });
const FORBIDDEN = outcome({ status: 403, code: 'FORBIDDEN' });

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

async function signIn(email: string, who: string): Promise<{ as: Client; session: Session }> {
  const file = secretFile('fixture-users.json');
  const passwords = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
  const as = client();
  const reply = await as('POST', '/api/v1/session', { email, password: passwords[email] });
  check(`${who} (${email}) giriş yapar`, OK, outcome(reply));
  return { as, session: reply.json as unknown as Session };
}

async function choose(as: Client, session: Session, slug: string): Promise<string> {
  const membership = session.memberships.find(({ tenant }) => tenant.slug === slug);
  if (!membership) throw new DemoError(`${slug} üyeliği yok`);
  const reply = await as('PUT', '/api/v1/session/active-tenant', { membershipId: membership.id });
  check(`${membership.tenant.name} şirketinde çalışmayı seçer`, OK, outcome(reply));
  return membership.id;
}

const tree = async (as: Client): Promise<Node[]> =>
  (await as('GET', '/api/v1/organization/tree')).json['nodes'] as Node[];

const KINDS: Readonly<Record<string, string>> = {
  legal_entity: 'tüzel kişi',
  branch: 'şube',
  department: 'departman',
  team: 'ekip',
};

/** The end of an id: enough to see that two nodes of one name are two records. */
const short = (id: string) => `…${id.slice(-6)}`;

function printTree(nodes: readonly Node[], parent: string | null = null, depth = 2): void {
  for (const node of nodes.filter(({ parentId }) => parentId === parent)) {
    const kind = KINDS[node.type] ?? node.type;
    say(`${'  '.repeat(depth)}- ${node.name} (${kind}, kayıt ${short(node.id)})`);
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
  let timer: NodeJS.Timeout | undefined;
  try {
    await new Promise<void>((ready, failed) => {
      child.stdout.once('data', () => {
        ready();
      });
      child.once('exit', () => {
        failed(new DemoError('worker başlamadı'));
      });
      timer = setTimeout(() => {
        failed(new DemoError('worker 30 saniyede hazır olmadı'));
      }, 30_000);
    });
  } catch (error) {
    child.kill('SIGKILL');
    throw error;
  } finally {
    clearTimeout(timer);
  }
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

const done = (states: readonly string[]) =>
  `${String(states.filter((state) => state === 'completed').length)} / ${String(states.length)}`;

// -------------------------------------------------------------------------------------------------

/** What the route of the demonstration asks for; no module of the product. */
const DEMO_PERMISSIONS = definePermissions({
  module: 'demo',
  entities: [
    {
      ...{ resource: 'effect', table: 'app.demo_effect', scopes: ['organization'] },
      actions: [{ action: 'publish', effect: 'write', description: 'Publish the event' }],
    },
  ],
});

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
  run('scripts/dev/sync-catalogue.ts');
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
      testPermissions: [DEMO_PERMISSIONS],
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
    step('1. İki şirket, iki yönetici: kim giriş yaptı, hangi şirkette, ne görüyor');
    say('  Acme ve Borea iki ayrı müşteri şirket (ikisi de sentetik). İki ağaçta düğüm ADLARI');
    say('  bilerek aynıdır; kayıtlar farklıdır: her satırın sonundaki kayıt numarasına bakın.');
    const people = [];
    for (const slug of ['acme-demo', 'borea-demo']) {
      const { as, session } = await signIn(`manager@${slug}.example`, 'yönetici');
      await choose(as, session, slug);
      const view = (await as('GET', '/api/v1/session')).json as unknown as Session;
      const active = view.memberships.find(({ id }) => id === view.activeMembershipId);
      const company = String((await as('GET', '/api/v1/tenant')).json['name']);
      check('oturumun çalıştığı şirket, seçilen şirkettir', slug, active?.tenant.slug);
      const nodes = await tree(as);
      say(`  ${view.person.displayName}, ${company} organizasyon ağacı:`);
      printTree(nodes);
      people.push({ as, nodes, company });
    }
    const [a, b] = people;
    if (!a || !b) throw new DemoError('iki kullanıcı yok');
    const ids = (nodes: readonly Node[]) => new Set(nodes.map(({ id }) => id));
    const common = [...ids(a.nodes)].filter((id) => ids(b.nodes).has(id));
    check('iki ağaçta ortak olan kayıt sayısı', 0, common.length);

    step(`2. ${a.company} yöneticisi, ${b.company} şirketinin bir ekibini değiştirmeye çalışır`);
    const theirs = named(b.nodes, 'Cedar Ekibi');
    const rename = (id: string) =>
      a.as('PATCH', `/api/v1/organization/nodes/${id}`, { expectedVersion: 1, name: 'Ele geçti' });
    check(
      `Acme oturumu, Borea'nın "${theirs.name}" kaydının (${short(theirs.id)}) adını değiştirmek ister`,
      NOT_FOUND,
      outcome(await rename(theirs.id)),
    );
    check(
      'hiçbir yerde olmayan bir numara aynı cevabı alır (cevap, kaydın var olduğunu söylemez)',
      NOT_FOUND,
      outcome(await rename(newId())),
    );
    const after = named(await tree(b.as), 'Cedar Ekibi');
    check(
      'Borea kendi ekibine bakar: adı ve değişiklik sayacı (1 = hiç değişmemiş)',
      [theirs.name, 1],
      [after.name, after.version],
    );
    const own = named(a.nodes, 'Atlas Ekibi');
    check(
      `karşılaştırma: Acme aynı isteği kendi "${own.name}" kaydı için yapar`,
      OK,
      outcome(await rename(own.id)),
    );

    step('3. İki şirkette de üye olan bir kişi, şirket değiştirir');
    const both = await signIn('shared@example.org', 'iki üyelikli kişi');
    check('kişinin üye olduğu şirket sayısı', 2, both.session.memberships.length);
    let membershipId = '';
    for (const [slug, side] of [
      ['acme-demo', a],
      ['borea-demo', b],
    ] as const) {
      membershipId = await choose(both.as, both.session, slug);
      const seen = [...ids(await tree(both.as))];
      const belong = ids(side.nodes);
      check(
        `gördüğü ${String(side.nodes.length)} düğümün kaçı ${side.company} kaydı`,
        `${String(side.nodes.length)} / ${String(side.nodes.length)}`,
        `${String(seen.filter((id) => belong.has(id)).length)} / ${String(seen.length)}`,
      );
    }

    step('4. Bu kişinin Borea üyeliği pasife alınır; aynı oturumla aynı istek tekrarlanır');
    const myCompany = () => both.as('GET', '/api/v1/tenant');
    check('önce: "çalıştığım şirketin bilgisi" isteği', OK, outcome(await myCompany()));
    // No route does this yet: the administrator does it in the database.
    sql(`UPDATE app.membership SET status = 'inactive', version = version + 1
         WHERE id = '${z.uuid().parse(membershipId)}'`);
    say('  (üyelik veritabanında pasife alındı: bunu yapan bir ekran veya API henüz yok)');
    check('sonra: aynı istek, aynı oturum', FORBIDDEN, outcome(await myCompany()));

    step('5. Bir olay yayınlanır, arka plan süreci işler; aynı olay ikinci kez gelir');
    say(`  Olayın etkisi: ${a.company} "Destek" departmanına "${EFFECT} …" adlı yeni bir ekip`);
    say(
      '  eklenmesi. "Etki sayısı" bu addaki ekiplerin sayısıdır; 2 olsaydı iş iki kez yapılmıştı.',
    );
    worker = await startDemoWorker();
    const parentId = named(a.nodes, 'Destek').id;
    const published = await a.as('POST', '/api/v1/demo/effects', { parentId });
    check('olay yayınlanır', OK, outcome(published));
    const effects = async () => (await tree(a.as)).filter((n) => n.name.startsWith(EFFECT)).length;
    check('arka plan işi tamamlanan teslim sayısı', '1 / 1', done(await jobs(1)));
    check('etki sayısı', 1, await effects());
    // The same job data, so the same event id, put on the queue again.
    sql(`INSERT INTO pgboss.job (name, data, retry_limit, retry_delay, dead_letter)
         SELECT q.name, j.data, q.retry_limit, q.retry_delay, q.dead_letter
         FROM pgboss.job j JOIN pgboss.queue q ON q.name = j.name WHERE j.name = '${CONSUMER}'`);
    say('  (aynı olay kuyruğa bir kez daha konur)');
    check('arka plan işi tamamlanan teslim sayısı', '2 / 2', done(await jobs(2)));
    check('etki sayısı hâlâ', 1, await effects());

    step('6. Uygulamanın veritabanı kullanıcısı (app_runtime) denetim kaydını silmeye çalışır');
    say('  Denetim (audit) kaydı "kim, ne zaman, ne yaptı" listesidir; silinememelidir.');
    const [acme] = sql("SELECT id FROM app.tenant WHERE slug = 'acme-demo'").split('\n');
    const count = () => Number(sql('SELECT count(*) FROM app.audit_event'));
    const before = count();
    const attempt = sqlAs(
      'app_runtime',
      `BEGIN; SET LOCAL app.tenant_id = '${z.uuid().parse(acme)}';
       SELECT count(*) FROM app.audit_event; DELETE FROM app.audit_event;`,
    );
    check('bu kullanıcı Acme kayıtlarını okuyabiliyor', true, Number(attempt.out) > 0);
    check(
      'silme komutu veritabanınca reddedilir',
      'ERROR:  permission denied for table audit_event',
      attempt.error.split('\n')[0],
    );
    check('bütün kayıtların sayısı (önceki ile aynı)', before, count());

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
