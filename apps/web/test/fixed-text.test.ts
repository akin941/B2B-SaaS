import { globSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixedTexts } from './fixed-text.ts';

const source = resolve(import.meta.dirname, '../src');

describe('fixed text in components', () => {
  it('is nowhere in the app', () => {
    const files = globSync('**/*.tsx', { cwd: source });
    expect(files.length).toBeGreaterThan(8);
    const found = files.flatMap((file) =>
      fixedTexts(file, readFileSync(join(source, file), 'utf8')),
    );
    expect(found).toEqual([]);
  });

  it.each([
    ['text of an element', '<p>Hello</p>', 'Hello'],
    ['text in Turkish letters only', '<p>ş</p>', 'ş'],
    ['text of a fragment', '<>Merhaba</>', 'Merhaba'],
    ['a string as a child', "<p>{'Hello'}</p>", 'Hello'],
    ['a branch of a child', "<p>{ok ? t('a') : 'Failed'}</p>", 'Failed'],
    ['a fallback of a child', "<p>{name ?? 'Nobody'}</p>", 'Nobody'],
    ['the text after a condition', "<p>{ok && 'Saved'}</p>", 'Saved'],
    ['a template as a child', '<p>{`${count} items`}</p>', 'items'],
    ['an aria-label', '<button aria-label="Close" />', 'Close'],
    ['a title', "<abbr title={'Number'} />", 'Number'],
    ['a placeholder', '<input placeholder="Search" />', 'Search'],
    ['an alt text', '<img alt={`Logo of ${name}`} />', 'Logo of'],
  ])('is found: %s', (_, jsx, text) => {
    const found = fixedTexts('fixture.tsx', `export const Fixture = () => (${jsx});`);
    expect(found).toEqual([`fixture.tsx:1: ${text}`]);
  });

  it.each([
    ['catalogue calls', "<p aria-label={t('a.b')}>{t('c.d', { name })}</p>"],
    ['attributes that show nothing', '<a className="link" href="#content" id="x" type="button" />'],
    ['signs without letters', "<p>— {count} · {'/'}</p>"],
    ['a comparison', "<p>{state === 'ready' ? value : null}</p>"],
    ['a condition', "<p>{kind === 'error' && value}</p>"],
  ])('allows %s', (_, jsx) => {
    expect(fixedTexts('fixture.tsx', `export const Fixture = () => (${jsx});`)).toEqual([]);
  });
});
