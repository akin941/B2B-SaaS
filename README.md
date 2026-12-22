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
