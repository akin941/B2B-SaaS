// The SDK stays behind the port: only this package imports it, and no type of it is in what the
// package exports.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '../../..');
const PACKAGE = resolve(ROOT, 'poc/runtime-d1');
const ENTRY = resolve(PACKAGE, 'src/index.ts');
const SDK = /^(ai|@ai-sdk\/.+)(\/|$)/;

/** Every module a source names, in `from`, `import '…'`, `import('…')` and `require('…')`. */
const specifiers = (source: string): string[] =>
  ts.preProcessFile(source, true, true).importedFiles.map((file) => file.fileName);

/** The declarations of what `entry` exports, followed through the files of this package. */
function exportedImports(planted?: string): string[] {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2025,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    types: ['node'],
    typeRoots: [resolve(ROOT, 'node_modules/@types')],
    strict: true,
    skipLibCheck: true,
    declaration: true,
    emitDeclarationOnly: true,
    allowImportingTsExtensions: true,
  };
  const host = ts.createCompilerHost(options);
  const read = host.readFile.bind(host);
  host.readFile = (file) =>
    file === ENTRY && planted !== undefined ? `${read(file) ?? ''}\n${planted}` : read(file);
  const emitted = new Map<string, string>();
  host.writeFile = (_file, text, _bom, _onError, sources) => {
    for (const source of sources ?? []) emitted.set(source.fileName, text);
  };
  ts.createProgram([ENTRY], options, host).emit();

  const seen = new Set<string>();
  const found: string[] = [];
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const declarations = emitted.get(file);
    if (declarations === undefined) throw new Error(`no declarations of ${file}`);
    for (const name of specifiers(declarations)) {
      if (name.startsWith('.')) visit(resolve(dirname(file), name));
      else found.push(name);
    }
  };
  visit(ENTRY);
  return found;
}

const sources = (directory: string): string[] =>
  readdirSync(resolve(ROOT, directory), { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.[cm]?[jt]sx?$/.test(name) && !name.includes('node_modules'))
    .map((name) => `${directory}/${name}`);

const importsOfSdk = (file: string, source: string) =>
  specifiers(source)
    .filter((name) => SDK.test(name))
    .map((name) => `${file}: ${name}`);

describe('the SDK stays in this package', () => {
  it('nothing else in the workspace imports or declares it', () => {
    const files = ['apps', 'packages', 'modules', 'poc', 'scripts']
      .flatMap(sources)
      .filter((file) => !file.startsWith('poc/runtime-d1/'));
    expect(files.length).toBeGreaterThan(100);
    expect(
      files.flatMap((file) => importsOfSdk(file, readFileSync(resolve(ROOT, file), 'utf8'))),
    ).toEqual([]);
    const manifests = ['apps', 'packages', 'modules', 'poc'].flatMap((top) =>
      readdirSync(resolve(ROOT, top), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name !== 'runtime-d1')
        .map((entry) => `${top}/${entry.name}/package.json`),
    );
    for (const manifest of ['package.json', ...manifests]) {
      const { dependencies, devDependencies } = JSON.parse(
        readFileSync(resolve(ROOT, manifest), 'utf8'),
      ) as Record<string, Record<string, string> | undefined>;
      const names = Object.keys({ ...dependencies, ...devDependencies });
      expect(names.filter((name) => SDK.test(name))).toEqual([]);
    }
  });

  it('is red on a planted import', () => {
    const planted = "import { streamText } from 'ai';\nawait import('@ai-sdk/anthropic');";
    expect(importsOfSdk('x.ts', planted)).toEqual(['x.ts: ai', 'x.ts: @ai-sdk/anthropic']);
  });

  it('exports no type of it', () => {
    const found = exportedImports();
    expect(found).toContain('@aibos/ai-ports');
    expect(found.filter((name) => SDK.test(name))).toEqual([]);
  }, 60_000);

  it.each([
    "export type Leak = import('ai').ModelMessage;",
    "import { jsonSchema } from 'ai';\nexport const leak = () => jsonSchema({});",
    "export { streamText } from 'ai';",
  ])(
    'is red on a planted leak: %s',
    (planted) => {
      expect(exportedImports(planted).filter((name) => SDK.test(name))).not.toEqual([]);
    },
    60_000,
  );
});
