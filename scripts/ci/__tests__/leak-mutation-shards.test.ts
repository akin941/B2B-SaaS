/**
 * The mutation cases are dealt to the shards completely and each once. The list is that of the real
 * file, collected by Vitest with no database (packages/testing/test/leak-gate/listing/). The dealing
 * itself is tested in packages/testing/test/leak-gate/shard.test.ts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LEAK_CONFIG, MUTATION_SHARDS } from '../leak-shards.ts';
import { root, run } from './helpers.ts';

const CONFIG = 'packages/testing/test/leak-gate/listing/vitest.config.ts';
const COVERAGE = 'every check about the database was turned red by some break';

/** The titles the run would take; `shard` undefined: the variable is not set. */
function list(shard: string | undefined) {
  const env =
    shard === undefined ? 'env -u LEAK_MUTATION_SHARD' : `env LEAK_MUTATION_SHARD=${shard}`;
  const [command = '', ...args] = env.split(' ');
  const { status, stdout, stderr } = run(command, [
    ...args,
    ...['pnpm', 'exec', 'vitest', 'list', '--json', '--no-static-parse', '--config', CONFIG],
  ]);
  const found = status === 0 ? (JSON.parse(stdout.slice(stdout.indexOf('['))) as unknown) : [];
  const names = (found as { name: string }[]).map(({ name }) => name);
  return { status, names, output: stdout + stderr };
}

/** What is wrong with `parts` as a split of `all`. */
function problems(all: readonly string[], parts: readonly (readonly string[])[]): string[] {
  const taken = parts.flat();
  return [
    ...(all.length === 0 ? ['no case at all'] : []),
    ...parts.flatMap((part, i) => (part.length === 0 ? [`empty part ${String(i + 1)}`] : [])),
    ...all.filter((name) => !taken.includes(name)).map((name) => `in no part: ${name}`),
    ...taken.filter((name) => !all.includes(name)).map((name) => `unknown: ${name}`),
    ...taken.filter((name, i) => taken.indexOf(name) !== i).map((name) => `twice: ${name}`),
  ];
}

describe('the cases of the mutation suite', { timeout: 300_000 }, () => {
  it(`are dealt to the ${String(MUTATION_SHARDS)} shards completely and each once`, () => {
    const all = list(undefined).names;
    const parts = Array.from({ length: MUTATION_SHARDS }, (_, i) =>
      list(`${String(i + 1)}/${String(MUTATION_SHARDS)}`),
    );
    // Titles are the keys of this comparison, so they must tell the cases apart.
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBeGreaterThan(200);
    expect(
      problems(
        all,
        parts.map((part) => part.names),
      ),
    ).toEqual([]);
    // The test over all checks is of the first shard alone.
    expect(parts.map((part) => part.names.includes(COVERAGE))).toEqual(
      parts.map((_, i) => i === 0),
    );
    expect(parts[0]?.output).not.toContain('Error');
    // The comparison is red when a shard is left out, or run twice.
    const [first = { names: [] }, ...others] = parts;
    expect(
      problems(
        all,
        others.map((part) => part.names),
      ).join('\n'),
    ).toContain('in no part: ');
    expect(
      problems(
        all,
        [first, ...parts].map((part) => part.names),
      ).join('\n'),
    ).toContain('twice: ');
  });

  // The very script, with the listing in place of the run: the variable is cleared, so all of the
  // cases are there.
  it('are all there for `pnpm test:leak`, whatever the surroundings say', () => {
    const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    const whole = `vitest run --config ${LEAK_CONFIG}`;
    const listing = `vitest list --json --no-static-parse --config ${CONFIG}`;
    const command = scripts['test:leak']?.replace(whole, listing) ?? '';
    expect(command).toContain(listing);
    const count = (script: string) => {
      const { status, stdout } = run('pnpm', ['exec', 'sh', '-c', script], {
        env: { LEAK_MUTATION_SHARD: '1/4' },
      });
      expect(status).toBe(0);
      return (JSON.parse(stdout.slice(stdout.indexOf('['))) as unknown[]).length;
    };
    const all = list(undefined).names.length;
    expect(count(command)).toBe(all);
    // Without the clearing, the same surroundings would leave most of them out.
    expect(count(listing)).toBeLessThan(all / 2);
  });

  it('a shard says PARTIAL in the last line of its run, the whole suite does not', () => {
    // Every case is filtered out, so nothing needs a database.
    const last = (shard: string[]) => {
      const { stdout } = run('env', [
        ...shard,
        ...['pnpm', 'exec', 'vitest', 'run', '--config', CONFIG, '-t', 'no case has this name'],
      ]);
      return stdout.trim().split('\n').at(-1);
    };
    const all = list(undefined).names.length;
    expect(last(['LEAK_MUTATION_SHARD=2/4'])).toMatch(
      new RegExp(`^PARTIAL: mutation shard 2 of 4, \\d+ of ${String(all)} cases$`),
    );
    expect(last(['-u', 'LEAK_MUTATION_SHARD'])).not.toContain('PARTIAL');
  });

  it.each(['', '1/3', '5/4', '0/4', 'mutation-1'])(
    'collects nothing and fails for LEAK_MUTATION_SHARD=%j',
    (value) => {
      const result = list(value);
      expect(result.status).not.toBe(0);
      expect(result.output).toContain('LEAK_MUTATION_SHARD must be i/n');
    },
  );
});
