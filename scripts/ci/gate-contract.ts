/**
 * What `gate` must see, held outside the self-tests: the checks that protect the split of the
 * self-tests run inside its shards, so an edit of ci.yml that drops a shard would drop them with it.
 * aggregate-gate.ts and every self-test shard (suite-shards.ts) read this. No dependency: the
 * `gate` job installs none.
 */

/** Every job `gate` needs, no fewer and no more. */
export const REQUIRED_JOBS: readonly string[] = [
  'typecheck',
  'lint',
  'boundaries',
  'test',
  'ci-selftest',
  'secret-scan',
  'supply-chain',
  'db-tests',
  'db-leak',
  'db-check',
  'browser',
  'test-tamper',
  'select-targets',
];

/** The job as it must stand in ci.yml, comments and the pinned commits aside. */
const selftestJob = (shards: readonly string[]): string[] => [
  '  ci-selftest:',
  '    name: ci-selftest',
  '    runs-on: ubuntu-24.04',
  '    timeout-minutes: 15',
  '    strategy:',
  '      fail-fast: false',
  '      matrix:',
  `        shard: [${shards.join(', ')}]`,
  '    env:',
  '      SELFTEST_SHARD: ${{ matrix.shard }}',
  '    steps:',
  '      - uses: actions/checkout@<commit>',
  '        with:',
  '          fetch-depth: 0',
  '          persist-credentials: false',
  '      - uses: ./.github/actions/setup',
  '      - run: node scripts/ci/suite-shards.ts selftest "$SELFTEST_SHARD"',
];

const EDIT =
  'If .github/workflows/ci.yml is meant to change, change selftestJob in scripts/ci/gate-contract.ts too';

/**
 * What is wrong with the `ci-selftest` job of this ci.yml: its matrix must be exactly `shards`, and
 * nothing in it may differ, so that no shard is left out, skipped or hollow. Compared as text,
 * since there is no YAML parser without an install.
 */
export function selftestJobProblems(workflow: string, shards: readonly string[]): string[] {
  const lines = workflow.split('\n');
  const starts = lines.flatMap((line, i) => (line === '  ci-selftest:' ? [i] : []));
  const [start] = starts;
  if (start === undefined || starts.length > 1) {
    return [`ci.yml has ${String(starts.length)} ci-selftest jobs, not one. ${EDIT}`];
  }
  // The job ends at the next line indented no deeper than its name.
  const end = lines.findIndex((line, i) => i > start && /^ {0,2}[^ #]/.test(line));
  const found = lines
    .slice(start, end < 0 ? undefined : end)
    .filter((line) => !/^\s*(#|$)/.test(line))
    .map((line) => line.replace(/@[0-9a-f]{40}( #.*)?$/, '@<commit>'));
  const expected = selftestJob(shards);
  const length = Math.max(found.length, expected.length);
  for (let i = 0; i < length; i += 1) {
    if (found[i] !== expected[i]) {
      return [
        `ci.yml: the ci-selftest job differs: expected ${JSON.stringify(expected[i] ?? 'its end')}, ` +
          `found ${JSON.stringify(found[i] ?? 'its end')}. ${EDIT}`,
      ];
    }
  }
  return [];
}
