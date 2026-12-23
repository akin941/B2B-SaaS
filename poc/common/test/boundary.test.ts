// A2: neither the port nor the PoC code imports an agent framework. The boundary check holds
// workspace imports; this holds external ones to a closed list.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '../../..');
const IMPORT = /(?:\bfrom\s+|\bimport\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)(['"])([^'"\n]+)\1/g;

const specifiers = (source: string): string[] =>
  [...source.matchAll(IMPORT)].map((match) => match[2] ?? '');

function sources(directory: string): string[] {
  return readdirSync(resolve(ROOT, directory), { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.[cm]?[jt]sx?$/.test(name) && !name.includes('node_modules'))
    .map((name) => resolve(ROOT, directory, name));
}

/** Every package name that is not in `allowed`; relative and `node:` imports are no package. */
function foreign(source: string, allowed: readonly string[]): string[] {
  return specifiers(source).filter(
    (name) =>
      !name.startsWith('.') &&
      !name.startsWith('node:') &&
      !allowed.some((one) => name === one || name.startsWith(`${one}/`)),
  );
}

const manifest = (directory: string) =>
  JSON.parse(readFileSync(resolve(ROOT, directory, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

const POC_ALLOWED = [
  '@aibos/ai-ports',
  '@aibos/config',
  '@aibos/contracts',
  '@aibos/db',
  '@aibos/testing',
  'kysely',
  'zod',
  'pg',
  '@types/pg',
  'vitest',
];

describe('no agent framework', () => {
  it('ai-ports has no import and no dependency at all', () => {
    const files = sources('packages/ai-ports/src');
    expect(files.length).toBeGreaterThan(1);
    const found = files.flatMap((file) => specifiers(readFileSync(file, 'utf8')));
    expect(found.filter((name) => !name.startsWith('.'))).toEqual([]);
    const { dependencies, devDependencies } = manifest('packages/ai-ports');
    expect({ ...dependencies, ...devDependencies }).toEqual({});
  });

  it('poc/common imports only what is listed here, none of it a framework', () => {
    const files = sources('poc/common').filter((file) => file !== import.meta.filename);
    expect(files.length).toBeGreaterThan(10);
    const found = files.flatMap((file) =>
      foreign(readFileSync(file, 'utf8'), POC_ALLOWED).map((name) => `${file}: ${name}`),
    );
    expect(found).toEqual([]);
    const { dependencies, devDependencies } = manifest('poc/common');
    expect(Object.keys({ ...dependencies, ...devDependencies }).sort()).toEqual(
      POC_ALLOWED.filter((name) => name !== 'vitest').toSorted(),
    );
  });

  it('is red on a framework import in each form', () => {
    const planted = [
      "import { generateText } from 'ai';",
      "import type { Options } from '@anthropic-ai/claude-agent-sdk';",
      "export * from 'ai/rsc';",
      "const x = await import('@ai-sdk/anthropic');",
      "import 'langchain';",
    ].join('\n');
    expect(foreign(planted, POC_ALLOWED)).toEqual([
      'ai',
      '@anthropic-ai/claude-agent-sdk',
      'ai/rsc',
      '@ai-sdk/anthropic',
      'langchain',
    ]);
  });
});
