/**
 * Who imports `@aibos/db/bootstrap` is a boundary rule; this checks that nobody hands it on. The
 * public entry of every other package is read with the TypeScript checker, so a new name, a wrapper
 * object or a detour through another file changes nothing.
 */
import { globSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { root } from './helpers.ts';

const bootstrap = join(root, 'packages/db/src/bootstrap/index.ts');
const scratch = mkdtempSync(join(tmpdir(), 'bootstrap-exports-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const GUARDED = ['createAuthDb', 'createDb', 'createQueueDatabase', 'issueTenantContext'];
/** Objects in objects: deep enough for a wrapper, and an end for types that contain themselves. */
const DEPTH = 4;

/** `entry: path to the guarded function`, for every export through which one can be reached. */
function handedOn(entries: readonly string[], paths: Record<string, string[]> = {}): string[] {
  const program = ts.createProgram([...entries, bootstrap], {
    allowImportingTsExtensions: true,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true,
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ESNext,
    types: ['node'],
    typeRoots: [join(root, 'node_modules/@types')],
    paths,
  });
  const checker = program.getTypeChecker();
  const exportsOf = (file: string) => {
    const source = program.getSourceFile(file);
    if (!source) throw new Error(`cannot read ${file}`);
    const symbol = checker.getSymbolAtLocation(source);
    // A file without exports is no module.
    return { source, symbols: symbol ? checker.getExportsOfModule(symbol) : [] };
  };
  const guarded = new Set<ts.Node | undefined>();
  for (const symbol of exportsOf(bootstrap).symbols) {
    if (!GUARDED.includes(symbol.name)) continue;
    guarded.add(checker.getAliasedSymbol(symbol).valueDeclaration);
  }
  if (guarded.size !== GUARDED.length || guarded.has(undefined)) {
    throw new Error('the guarded functions were not found');
  }

  const found: string[] = [];
  for (const entry of entries) {
    const { source, symbols } = exportsOf(entry);
    const visit = (type: ts.Type, path: string, seen: readonly ts.Type[]): void => {
      if (seen.includes(type) || seen.length > DEPTH) return;
      const signatures = [...type.getCallSignatures(), ...type.getConstructSignatures()];
      if (signatures.some(({ declaration }) => guarded.has(declaration))) {
        found.push(path);
        return;
      }
      const inner = [...seen, type];
      for (const property of type.getProperties()) {
        const next = checker.getTypeOfSymbolAtLocation(property, source);
        visit(next, `${path}.${property.name}`, inner);
      }
    };
    for (const symbol of symbols) {
      const name = entry.replace(`${root}/`, '').replace(`${scratch}/`, '');
      visit(checker.getTypeOfSymbolAtLocation(symbol, source), `${name}: ${symbol.name}`, []);
    }
  }
  return found;
}

function fixture(name: string, content: string): string {
  const file = join(scratch, name);
  writeFileSync(file, content);
  return file;
}

/** The fixtures are in no package, so nothing resolves for them by itself. */
const PATHS = {
  '@aibos/db/bootstrap': [bootstrap],
  '@aibos/events': [join(scratch, 'events.ts')],
};
const IMPORT = `import { ${GUARDED.join(', ')} } from '@aibos/db/bootstrap';\n`;

describe('what opens a database or issues a tenant context', () => {
  it('are handed on by the public entry of no package', { timeout: 60_000 }, () => {
    const entries = globSync(
      [
        '{apps,packages,modules}/*/src/index.ts',
        'packages/identity/src/better-auth/index.ts',
        'packages/events/src/worker/index.ts',
      ],
      { cwd: root },
    );
    expect(entries.length).toBeGreaterThan(15);
    // Its main entry included: it has a list of its own in packages/db/test/exports.test.ts.
    expect(handedOn(entries.map((file) => join(root, file)))).toEqual([]);
  });

  it.each<[string, string, string[]]>([
    ['export … from', "export { createDb } from '@aibos/db/bootstrap';\n", ['createDb']],
    [
      'export … from under another name',
      "export { issueTenantContext as make } from '@aibos/db/bootstrap';\n",
      ['make'],
    ],
    [
      'import, then export',
      `${IMPORT}export { ${GUARDED.join(', ')} };\n`,
      GUARDED,
    ],
    [
      'a wrapper object',
      `${IMPORT}export const tools = { inner: { createDb }, make: issueTenantContext };\n`,
      ['tools.inner.createDb', 'tools.make'],
    ],
    ['a class', `${IMPORT}export class Tools {\n  make = createDb;\n}\n`, ['Tools.prototype.make']],
    ['export *', "export * from '@aibos/db/bootstrap';\n", GUARDED],
    [
      'a detour through another package',
      "export { publish } from '@aibos/events';\n",
      ['publish.open'],
    ],
  ])('are found behind %s', { timeout: 60_000 }, (_, content, expected) => {
    fixture('events.ts', `${IMPORT}export const publish = { open: createDb };\n`);
    const file = fixture('entry.ts', content);
    expect(handedOn([file], PATHS).sort()).toEqual(
      expected.map((path) => `entry.ts: ${path}`).sort(),
    );
  });

  it('may be called by what is exported', { timeout: 60_000 }, () => {
    const file = fixture(
      'entry.ts',
      `${IMPORT}export const provision = (db: Parameters<typeof issueTenantContext>[0], tenantId: string) =>
         issueTenantContext(db, { tenantId, actor: { type: 'system', name: 'x' }, requestId: tenantId });\n`,
    );
    expect(handedOn([file], PATHS)).toEqual([]);
  });
});
