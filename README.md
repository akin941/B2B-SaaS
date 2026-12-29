# AI Business OS (geçici ad)

AI-native, modüler işletme platformu. Proje M1 aşamasındadır: araştırma ve mimari dokümanlarının yanında TypeScript monorepo iskeleti, modül sınır denetimi ve CI kapıları vardır; henüz iş işlevi ve deployment yoktur.

Başlangıç noktası: [docs/README.md](docs/README.md)

## Development

Prerequisites: Node.js 26.15.1 (see `.node-version`) and Corepack (`npm install -g corepack@0.37.0`, then `corepack enable`), which provides the pnpm version pinned in `package.json`. Node 26 does not bundle Corepack.

Activate pnpm only through Corepack. A pnpm 10 installed otherwise switches itself to pnpm 12 and leaves a stub that Turborepo cannot spawn (`Exec format error`); check with `which pnpm`.

```sh
pnpm install --frozen-lockfile
pnpm gate           # everything CI checks, see docs/process/CI_GATES.md
pnpm typecheck      # TypeScript, all packages
pnpm lint           # ESLint
pnpm format:check   # Prettier
pnpm test           # Vitest, including the gate self-tests
pnpm boundaries     # module boundary rules
```

## Web application

The API is started as in [apps/server/README.md](apps/server/README.md#yerelde-çalıştırma), with `AUTH_ORIGIN=http://127.0.0.1:5173`: it is the address the browser sees. Then:

```sh
pnpm --filter @aibos/web dev    # http://127.0.0.1:5173, loopback only; /api is proxied to http://127.0.0.1:3000
pnpm --filter @aibos/web build  # static files in apps/web/dist
```

`AIBOS_API_URL` and `AIBOS_WEB_PORT` change the proxy target and the port. What differs between installations is in `config.json` beside the built files (`apiBaseUrl`, a path on the same origin, and `defaultLocale`, `tr` or `en`); nothing of it is compiled into the bundle. The fixture users of `pnpm db:seed` sign in with the passwords of `infra/compose/.secrets/fixture-users.json`.

The browser suite uses a Chromium or Chrome that is already installed and needs a running database (`pnpm db:up`):

```sh
AIBOS_BROWSER_PATH=/usr/bin/google-chrome pnpm test:browser
```

For the deployment: the built app was tried under `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'` without a violation (`apps/web/e2e/policy.spec.ts`). Nothing sets these headers yet.

Before the first screen that changes data: the active tenant lives in the server session, so a tab that has not heard of a switch in another one still shows the old tenant. Every changing request must carry the tenant it was made for, and the server must refuse one that does not match.

