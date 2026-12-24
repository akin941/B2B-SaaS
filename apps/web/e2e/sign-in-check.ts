/**
 * Signs in one manager of each fixture tenant through the web server's proxy, with the app's own
 * API client, and checks the name of the tenant each of them is in. No browser:
 * `pnpm test:browser -- node apps/web/e2e/sign-in-check.ts`, or AIBOS_WEB_URL of a running
 * development server.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApiClient } from '../src/api/client.ts';
import { createApi } from '../src/api/endpoints.ts';

const web = process.env['AIBOS_WEB_URL'] ?? 'http://127.0.0.1:5173';
const passwords = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '../../../infra/compose/.secrets/fixture-users.json'),
    'utf8',
  ),
) as Record<string, string>;

/** What a browser does by itself: it keeps the session cookie and names its origin. */
function browserLike(): typeof fetch {
  let cookie = '';
  return async (path, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', new URL(web).origin);
    if (cookie !== '') headers.set('cookie', cookie);
    const answer = await fetch(new URL(path as string, web), { ...init, headers });
    const [set] = answer.headers.getSetCookie();
    if (set !== undefined) cookie = set.split(';')[0] ?? '';
    return answer;
  };
}

for (const [email, expected] of [
  ['manager@acme-demo.example', 'Acme Demo Hizmetleri'],
  ['manager@borea-demo.example', 'Borea Demo Danışmanlık'],
] as const) {
  const api = createApi(createApiClient({ baseUrl: '/api/v1', fetch: browserLike() }));
  await api.signIn({ email, password: passwords[email] ?? '' });
  const { name } = await api.readTenant();
  await api.signOut();
  const right = name === expected;
  console.log(`${right ? 'ok  ' : 'FAIL'} ${email} -> ${name}`);
  if (!right) process.exitCode = 1;
}
