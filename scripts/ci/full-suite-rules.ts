/**
 * What forces the full suite, one entry per rule, and which test files belong to the suites that
 * always run. See docs/process/CI_GATES.md. A rule may only ever be widened: a path that should
 * have forced the full suite and did not is a test that would be skipped.
 *
 * The `critical-path` rule has no pattern here: it is critical-paths.txt. `package-graph`,
 * `unknown` and `label` are decided by select-targets.ts.
 */
export interface Rule {
  id: string;
  patterns: RegExp[];
}

export const PATH_RULES: readonly Rule[] = [
  {
    id: 'toolchain',
    patterns: [
      /^(pnpm-lock\.yaml|pnpm-workspace\.yaml|package\.json|\.node-version)$/i,
      /^patches(\/|$)/i,
      /(^|\/)(\.npmrc|\.pnpmfile\.[^/]+|turbo\.json|tsconfig[^/]*\.json)$/i,
      /(^|\/)(eslint\.config\.[^/]+|\.eslintrc[^/]*|\.eslintignore)$/i,
      /(^|\/)(\.prettierrc[^/]*|prettier\.config\.[^/]+|\.prettierignore)$/i,
      /(^|\/)(vitest\.([^/]+\.)?config\.[^/]+|vitest\.(workspace|setup)\.[^/]+|vite\.config\.[^/]+)$/i,
      /(^|\/)\.dependency-cruiser\.[^/]+$/i,
    ],
  },
  {
    id: 'ci',
    patterns: [
      /^(\.github|infra|scripts\/ci|scripts\/dev)(\/|$)/i,
      /(^|\/)(Dockerfile[^/]*|[^/]+\.Dockerfile|Containerfile[^/]*|\.dockerignore)$/i,
      /(^|\/)(docker-)?compose[^/]*\.ya?ml$/i,
    ],
  },
  {
    id: 'database',
    patterns: [
      /(^|\/)migrations(\/|$)/i,
      /^packages\/db(\/|$)/i,
      /\.sql$/i,
      /\.db\.test\.[cm]?[jt]sx?$/i,
    ],
  },
  {
    id: 'security-core',
    patterns: [/^packages\/(authz|identity|platform|organization|audit|config)(\/|$)/i],
  },
  { id: 'shared-core', patterns: [/^packages\/(contracts|testing|events)(\/|$)/i] },
  {
    id: 'registry',
    patterns: [/^packages\/registry(\/|$)/i, /^modules\/(.*[/.])?manifest([./]|$)/i],
  },
];

/** Every rule id that can appear in `reasons` of a pull request. */
export const RULE_IDS: readonly string[] = [
  ...PATH_RULES.map((rule) => rule.id),
  'critical-path',
  'package-graph',
  'unknown',
  'label',
];

/**
 * The suites a targeted run would never narrow, with the test files each one holds. The
 * migration check is a command, not test files.
 */
export const ALWAYS_RUN: Readonly<Record<string, readonly RegExp[]>> = {
  'leak-gate': [/^packages\/(testing|db)\//, /\.db\.test\.[cm]?[jt]sx?$/],
  'authorization-tests': [/^packages\/authz\//],
  'migration-check': [],
};

export const FULL_LABEL = 'ci:full';

/** The workspace globs the package graph is built from. */
export const WORKSPACE_GLOBS: readonly string[] = ['apps/*', 'packages/*', 'modules/*'];

/** `<glob directory>/<name>` of the workspace package a path is in, if any. */
export function packageDirectory(path: string): string | undefined {
  return /^((?:apps|packages|modules)\/[^/]+)\//.exec(path)?.[1];
}
