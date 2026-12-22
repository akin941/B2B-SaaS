# AI Business OS (geçici ad)

AI-native, modüler işletme platformu. Proje şu an **Phase 0 — Architecture Discovery & Technical Research** aşamasındadır: bu depoda yalnız araştırma ve mimari dokümanları vardır; üretim kodu, scaffold veya deployment yoktur.

Başlangıç noktası: [docs/README.md](docs/README.md)

## Development

Prerequisites: Node.js 26.15.1 (see `.node-version`) and Corepack (`npm install -g corepack`, then `corepack enable`), which provides the pnpm version pinned in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm typecheck      # TypeScript, all packages
pnpm lint           # ESLint
pnpm format:check   # Prettier
pnpm test           # Vitest, including the gate self-tests
pnpm boundaries     # module boundary rules
```
