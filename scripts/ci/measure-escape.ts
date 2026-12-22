/**
 * Which failed test files would a targeted run not have run? Run when a later tier is red.
 * Usage: measure-escape.ts --selection <selection.json> --reports <file or directory>...
 * The reports are Vitest JSON reports. Run at the repository root that produced them.
 * Exit: 0 measured (with or without escapes: the red run stays red by itself), 2 not measurable.
 */
import { appendFileSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ALWAYS_RUN, packageDirectory } from './full-suite-rules.ts';
import type { Selection } from './select-targets.ts';
import { readReport } from './test-report.ts';

function readSelection(file: string): Selection {
  const value = JSON.parse(readFileSync(file, 'utf8')) as Partial<Selection> | null;
  const names = (list: unknown) =>
    Array.isArray(list) && list.every((item) => typeof item === 'string');
  if (
    (value?.mode !== 'full' && value?.mode !== 'targeted') ||
    !names(value.selectedPackages) ||
    !names(value.alwaysRun)
  ) {
    throw new Error(`${file} is not a selection`);
  }
  return value as Selection;
}

function packageName(directory: string): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as {
      name?: string;
    };
    return manifest.name;
  } catch {
    // No manifest: the file is in no package, which counts as not selected.
    return undefined;
  }
}

/** True when a targeted run of this selection would have run the file. */
function wouldRun(file: string, selection: Selection): boolean {
  if (selection.mode === 'full') return true;
  const always = selection.alwaysRun.flatMap((suite) => ALWAYS_RUN[suite] ?? []);
  if (always.some((pattern) => pattern.test(file))) return true;
  const directory = packageDirectory(file);
  const name = directory === undefined ? undefined : packageName(directory);
  return name !== undefined && selection.selectedPackages.includes(name);
}

function main(): void {
  const { values, positionals } = parseArgs({
    options: { selection: { type: 'string' }, reports: { type: 'string', multiple: true } },
    allowPositionals: true,
  });
  const given = [...(values.reports ?? []), ...positionals];
  if (values.selection === undefined || given.length === 0) {
    throw new Error('--selection and --reports are needed');
  }
  const selection = readSelection(values.selection);
  const reports = given.flatMap((path) =>
    statSync(path).isDirectory()
      ? readdirSync(path)
          .filter((name) => name.endsWith('.json'))
          .map((name) => join(path, name))
      : [path],
  );
  if (reports.length === 0) throw new Error('no test report');

  const root = resolve('.');
  const failed = new Set(
    reports
      .flatMap((file) => readReport(file))
      .filter((file) => file.status === 'failed')
      .map((file) => relative(root, file.name)),
  );
  const escapes = [...failed].sort().filter((file) => !wouldRun(file, selection));

  const lines = [
    `measure-escape: ${String(failed.size)} failed test files, ${String(escapes.length)} escapes (selection: ${selection.mode})`,
    ...escapes.map((file) => `  escape: ${JSON.stringify(file)}`),
  ];
  if (escapes.length > 0) {
    lines.push(
      'An escape is a defect of a selection rule or of the dependency graph: a targeted run would',
      'not have run this test. It is not closed before the rule or the graph is fixed.',
    );
  } else if (failed.size === 0) {
    lines.push('No test file failed: the red step is not a test.');
  }
  const text = lines.join('\n');
  console.log(text);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary) appendFileSync(summary, `### Escape measurement\n\n\`\`\`\n${text}\n\`\`\`\n`);
}

try {
  main();
} catch (error) {
  console.error(`measure-escape: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
