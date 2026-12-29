/** Contrast of two colours after WCAG 2.1, and the pairs of the token file that must hold it. */

export function tokens(css: string): Map<string, string> {
  return new Map(
    [...css.matchAll(/(--color-[a-z-]+):\s*(#[0-9a-f]{6})\s*;/g)].map(
      ([, name = '', value = '']) => [name, value] as const,
    ),
  );
}

function luminance(colour: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(colour.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [light = 0, dark = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

export interface Pair {
  readonly foreground: string;
  readonly background: string;
  /** 4.5 for text, 3 for the edge or the state of a control. */
  readonly minimum: 3 | 4.5;
}

const text = (foreground: string, ...backgrounds: string[]): Pair[] =>
  backgrounds.map((background) => ({ foreground, background, minimum: 4.5 }));
const control = (foreground: string, ...backgrounds: string[]): Pair[] =>
  backgrounds.map((background) => ({ foreground, background, minimum: 3 }));

export const PAIRS: readonly Pair[] = [
  ...text('--color-text', '--color-surface', '--color-bg', '--color-surface-sunken'),
  ...text('--color-text', '--color-accent-soft', '--color-danger-soft'),
  ...text('--color-text-muted', '--color-surface', '--color-bg', '--color-surface-sunken'),
  ...text('--color-accent', '--color-surface', '--color-bg', '--color-accent-soft'),
  ...text('--color-accent-strong', '--color-accent-soft'),
  ...text('--color-on-accent', '--color-accent', '--color-accent-strong'),
  ...text('--color-danger', '--color-surface', '--color-danger-soft'),
  ...control('--color-control-border', '--color-surface', '--color-bg', '--color-surface-sunken'),
  ...control('--color-accent', '--color-surface', '--color-surface-sunken'),
  ...control('--color-danger', '--color-surface', '--color-danger-soft'),
  ...control('--color-focus', '--color-surface', '--color-bg', '--color-surface-sunken'),
  ...control('--color-focus', '--color-accent-soft'),
];

export function tooFaint(colours: Map<string, string>, pairs: readonly Pair[]): string[] {
  return pairs.flatMap(({ foreground, background, minimum }) => {
    const [front, back] = [colours.get(foreground), colours.get(background)];
    if (!front || !back) return [`${foreground} on ${background}: not a token`];
    const ratio = contrast(front, back);
    return ratio >= minimum ? [] : [`${foreground} on ${background}: ${ratio.toFixed(2)}`];
  });
}
