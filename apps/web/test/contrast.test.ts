import { globSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrast, PAIRS, tokens, tooFaint } from './contrast.ts';

const styles = resolve(import.meta.dirname, '../src/styles');
const colours = tokens(readFileSync(join(styles, 'tokens.css'), 'utf8'));

describe('the colour pairs', () => {
  it('have the contrast of text and of controls', () => {
    expect(tooFaint(colours, PAIRS)).toEqual([]);
  });

  it('cover every colour of the token file but the lines that only separate', () => {
    const covered = new Set(PAIRS.flatMap((pair) => [pair.foreground, pair.background]));
    expect([...colours.keys()].filter((name) => !covered.has(name))).toEqual(['--color-border']);
  });

  it('are taken from the token file alone', () => {
    for (const file of globSync('*.css', { cwd: styles }).filter((name) => name !== 'tokens.css')) {
      const css = readFileSync(join(styles, file), 'utf8');
      // A shadow is no colour of a text or a control.
      expect(css.replaceAll(/box-shadow:[^;]+;/g, '')).not.toMatch(/#[0-9a-f]{3,8}\b|rgb|hsl/i);
    }
  });

  it('are measured after WCAG', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
  });

  it('fail for a faint pair and for a token that is gone', () => {
    const faint = new Map([...colours, ['--color-text-muted', '#9aa5af']]);
    expect(tooFaint(faint, PAIRS)).toContainEqual(
      expect.stringMatching(/^--color-text-muted on --color-surface: [23]\.\d\d$/),
    );
    const gone = new Map([...colours].filter(([name]) => name !== '--color-focus'));
    expect(tooFaint(gone, PAIRS)).toContain('--color-focus on --color-bg: not a token');
  });
});
