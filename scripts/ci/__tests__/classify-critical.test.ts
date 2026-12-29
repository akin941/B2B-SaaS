import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ci, run } from './helpers.ts';

const scratch = mkdtempSync(join(tmpdir(), 'classify-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function classify(input: string, patterns?: string) {
  const args = [join(ci, 'classify-critical.ts'), ...(patterns === undefined ? [] : [patterns])];
  return run(process.execPath, args, { input });
}

function result(...paths: string[]) {
  const { status, stdout } = classify(paths.join('\n') + '\n');
  expect(status).toBe(0);
  return JSON.parse(stdout) as { critical: boolean; matches: { path: string; pattern: string }[] };
}

function patternFile(name: string, content: string): string {
  const file = join(scratch, name);
  writeFileSync(file, content);
  return file;
}

describe('classify-critical', () => {
  it.each([
    ['.github/workflows/ci.yml', '.github/**'],
    ['.github/actions/setup/action.yml', '.github/**'],
    ['scripts/ci/critical-paths.txt', 'scripts/ci/**'],
    ['scripts/ci/__tests__/x.test.ts', 'scripts/ci/**'],
    ['migrations/0001.sql', '**/migrations/**'],
    ['modules/crm/migrations/0001.sql', '**/migrations/**'],
    ['packages/db/src/index.ts', 'packages/db/**'],
    ['packages/authz/src/index.ts', 'packages/authz/**'],
    ['packages/identity/src/index.ts', 'packages/identity/**'],
    ['packages/platform/src/index.ts', 'packages/platform/**'],
    ['packages/config/src/index.ts', 'packages/config/**'],
    ['packages/audit/src/index.ts', 'packages/audit/**'],
    ['packages/events/src/index.ts', 'packages/events/**'],
    ['packages/events/src/worker/verify.ts', 'packages/events/**'],
    ['packages/events/test/support/world.ts', 'packages/events/**'],
    ['packages/contracts/src/event.ts', 'packages/contracts/src/event.*'],
    ['packages/organization/src/index.ts', 'packages/organization/**'],
    // The only proof that the database holds the shape of the tree: the leak gate does not.
    ['packages/organization/test/org-node.db.test.ts', 'packages/organization/**'],
    ['packages/organization/migrations/20261223100000_org_node.sql', '**/migrations/**'],
    ['packages/registry/src/index.ts', 'packages/registry/**'],
    ['packages/contracts/src/context.ts', 'packages/contracts/src/context.*'],
    ['packages/testing/src/index.ts', 'packages/testing/**'],
    ['packages/testing/src/leak-gate/catalog.ts', 'packages/testing/src/leak-gate/**'],
    ['packages/testing/src/leak-gate/allowlist.ts', 'packages/testing/src/leak-gate/**'],
    ['packages/testing/fixtures/migrations/20260101000000_leak_sample.sql', '**/migrations/**'],
    ['packages/testing/test/leak-gate/gate.db.test.ts', 'packages/testing/test/leak-gate/**'],
    ['packages/testing/vitest.leak.config.ts', 'packages/testing/vitest.leak.config.ts'],
    ['apps/server/src/index.ts', 'apps/server/**'],
    // The log redaction and the audit.
    ['apps/server/src/logging.ts', 'apps/server/src/logging.ts'],
    ['packages/audit/src/record.ts', 'packages/audit/**'],
    ['packages/audit/migrations/20261224100000_audit_event.sql', '**/migrations/**'],
    // The guard, the composition root and the route contract.
    ['apps/server/src/http/guard.ts', 'apps/server/**'],
    ['apps/server/src/main.ts', 'apps/server/**'],
    ['packages/registry/src/route.ts', 'packages/registry/**'],
    ['infra/main.tf', 'infra/**'],
    ['Dockerfile', '**/Dockerfile*'],
    ['apps/web/Dockerfile.dev', '**/Dockerfile*'],
    ['compose.yaml', '**/compose*.y*ml'],
    ['dev/compose.test.yml', '**/compose*.y*ml'],
    ['pnpm-lock.yaml', 'pnpm-lock.yaml'],
    ['package.json', '**/package.json'],
    ['pnpm-workspace.yaml', 'pnpm-workspace.yaml'],
    ['.npmrc', '**/.npmrc'],
    ['turbo.json', '**/turbo.json'],
    ['vitest.setup.ts', '**/vitest.setup.*'],
    ['.dependency-cruiser.cjs', '.dependency-cruiser.*'],
    ['CLAUDE.md', '**/CLAUDE.md'],
    ['docs/process/DEVELOPMENT_WORKFLOW.md', 'docs/process/DEVELOPMENT_WORKFLOW.md'],
    ['Packages/DB/x.ts', 'packages/db/**'],
    ['vitest.config.ts', '**/vitest.config.*'],
    ['modules/crm/vitest.config.ts', '**/vitest.config.*'],
    ['modules/crm/vitest.workspace.ts', '**/vitest.workspace.*'],
    ['apps/web/vite.config.ts', '**/vite.config.*'],
    ['apps/web/playwright.config.ts', '**/playwright.config.*'],
    ['poc/runtime-a/vitest.trial.config.ts', '**/vitest.*.config.*'],
    ['modules/crm/vite.preview.config.mts', '**/vite.*.config.*'],
    ['apps/web/playwright.smoke.config.ts', '**/playwright.*.config.*'],
    ['apps/web/postcss.config.cjs', '**/postcss.config.*'],
    ['apps/web/.postcssrc.json', '**/.postcssrc*'],
    ['apps/web/.config/postcssrc', '**/.config/postcssrc*'],
    ['apps/web/e2e/support.ts', 'apps/web/e2e/**'],
    ['eslint.config.js', '**/eslint.config.*'],
    ['modules/crm/eslint.config.js', '**/eslint.config.*'],
    ['tsconfig.json', '**/tsconfig*.json'],
    ['modules/crm/tsconfig.build.json', '**/tsconfig*.json'],
    ['.prettierrc.json', '**/.prettierrc*'],
    ['apps/web/.prettierrc', '**/.prettierrc*'],
    ['.prettierignore', '**/.prettierignore'],
    ['apps/web/.prettierignore', '**/.prettierignore'],
    ['.gitignore', '**/.gitignore'],
    ['packages/db/src/.gitignore', '**/.gitignore'],
    ['.gitleaksignore', '**/.gitleaksignore'],
    ['modules/crm/.gitleaks.toml', '**/.gitleaks.toml'],
    ['scripts/dev/seed.ts', 'scripts/dev/**'],
    ['scripts/ci/secret-rules.toml', 'scripts/ci/**'],
    ['scripts/ci/secret-allowlist.txt', 'scripts/ci/**'],
    ['scripts/ci/license-allowlist.json', 'scripts/ci/**'],
    ['scripts/ci/audit-exceptions.txt', 'scripts/ci/**'],
    ['.node-version', '.node-version'],
    ['modules/crm/turbo.json', '**/turbo.json'],
    ['modules/crm/turbo.jsonc', '**/turbo.jsonc'],
    ['apps/web/package.json', '**/package.json'],
    ['.pnpmfile.cjs', '.pnpmfile.*'],
    ['patches/x.patch', 'patches/**'],
    ['modules/crm/.npmrc', '**/.npmrc'],
    ['.gitmodules', '.gitmodules'],
    ['.gitattributes', '.gitattributes'],
    ['dev/docker-compose.override.yaml', '**/docker-compose*.y*ml'],
    ['apps/web/web.Dockerfile', '**/*.Dockerfile'],
    ['dev/Containerfile', '**/Containerfile*'],
    ['apps/web/.dockerignore', '**/.dockerignore'],
    ['docs/process/CI_GATES.md', 'docs/process/CI_GATES.md'],
    ['docs/decisions/adr/0001.md', 'docs/decisions/**'],
    ['modules/crm/CLAUDE.md', '**/CLAUDE.md'],
    ['modules/crm/AGENTS.md', '**/AGENTS.md'],
    ['.claude/settings.json', '.claude/**'],
    ['packages/ai-core/src/index.ts', 'packages/ai-core/**'],
    ['packages/model-gateway/src/index.ts', 'packages/model-gateway/**'],
    ['packages/query/src/index.ts', 'packages/query/**'],
    ['modules/crm/src/report.sql', '**/*.sql'],
    ['modules/crm/migrations', '**/migrations/**'],
    ['packages/authz', 'packages/authz/**'],
    ['patches', 'patches/**'],
  ])('marks %s critical', (path, pattern) => {
    expect(result(path)).toEqual({ critical: true, matches: [{ path, pattern }] });
  });

  it('does not mark ordinary paths critical', () => {
    expect(
      result(
        'modules/crm/src/x.ts',
        'docs/product/PRD.md',
        'apps/web/src/a.tsx',
        'packages/dbx/src/index.ts',
        'scripts/cinema.ts',
      ),
    ).toEqual({ critical: false, matches: [] });
  });

  it('marks a rename out of a critical path, given its old and new path', () => {
    const { critical, matches } = result('packages/authz/src/a.ts', 'modules/crm/src/a.ts');
    expect(critical).toBe(true);
    expect(matches.map((m) => m.path)).toEqual(['packages/authz/src/a.ts']);
  });

  it('accepts an empty change list', () => {
    expect(JSON.parse(classify('').stdout)).toEqual({ critical: false, matches: [] });
  });

  it.each([
    ['empty', ''],
    ['comments-only', '# nothing\n\n'],
    ['bracket', 'packages/[db]/**\n'],
    ['negation', '.github/**\n!.github/x\n'],
    ['two-words', 'a b\n'],
    ['leading-slash', '/infra/**\n'],
    ['trailing-slash', 'infra/\n'],
  ])('fails on an %s pattern file', (name, content) => {
    const { status, stdout } = classify('modules/a.ts\n', patternFile(name, content));
    expect(status).not.toBe(0);
    expect(stdout).toBe('');
  });

  it('fails on a missing pattern file', () => {
    const { status, stdout } = classify('modules/a.ts\n', join(scratch, 'absent'));
    expect(status).not.toBe(0);
    expect(stdout).toBe('');
  });

  it.each(['"packages/db/\\303\\247.ts"', '/etc/passwd', 'a/../packages/db/x', 'a\tb', 'a\r'])(
    'fails on the malformed path %j',
    (path) => {
      const { status, stdout } = classify(`${path}\n`);
      expect(status).not.toBe(0);
      expect(stdout).toBe('');
    },
  );
});
