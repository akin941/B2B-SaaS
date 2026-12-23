Throwaway proof-of-concept code; nothing outside this directory may import from it.

- **What `poc/` may reach:** `packages/testing`, `contracts`, `ai-ports`, `db` (also `db/bootstrap` and `db/test-support`), `config` and other `poc/` packages. One test file also imports the catalog audit and its allow-list. `.dependency-cruiser.cjs` enforces this.
- **It can act as any tenant, by design:** it opens databases and issues tenant contexts itself. That is why nothing outside may depend on it.
- **Note for long runs:** an unused scratch database older than one hour can be swept by another test run. The working database of a world that was idle that long may be gone; `reset()` recovers, a `snapshot()` before it fails.
