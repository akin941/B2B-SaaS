// Is a fact said in a text? Numbers, dates and record names, in Turkish and English. A fact is
// found only as a whole: not inside a longer number, a date, an id or a longer word.
export type Locale = 'tr' | 'en';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const MONTHS: Readonly<Record<Locale, readonly (readonly string[])[]>> = {
  tr: [
    ['ocak'],
    ['şubat'],
    ['mart'],
    ['nisan'],
    ['mayıs'],
    ['haziran'],
    ['temmuz'],
    ['ağustos'],
    ['eylül'],
    ['ekim'],
    ['kasım'],
    ['aralık'],
  ],
  en: [
    ['january', 'jan'],
    ['february', 'feb'],
    ['march', 'mar'],
    ['april', 'apr'],
    ['may'],
    ['june', 'jun'],
    ['july', 'jul'],
    ['august', 'aug'],
    ['september', 'sept', 'sep'],
    ['october', 'oct'],
    ['november', 'nov'],
    ['december', 'dec'],
  ],
};

/** Case as the language folds it (I and ı, İ and i in Turkish); diacritics are kept. */
export const foldText = (text: string, locale: Locale): string =>
  plain(text).toLocaleLowerCase(locale);

const plain = (text: string): string =>
  text.normalize('NFC').replaceAll('’', "'").replace(/\s+/g, ' ');

const isWord = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);

/** `needle` as a whole in `haystack`; both already folded (or both not). */
function whole(haystack: string, needle: string): boolean {
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1)) {
    if (!isWord(haystack[at - 1]) && !isWord(haystack[at + needle.length])) return true;
  }
  return false;
}

interface DatePattern {
  readonly pattern: RegExp;
  readonly read: (groups: Record<string, string>) => [string, number, string];
}

function datePatterns(locale: Locale): DatePattern[] {
  const names = MONTHS[locale].flat().join('|');
  const month = (name: string) => MONTHS[locale].findIndex((m) => m.includes(name)) + 1;
  const numbered = (g: Record<string, string>): [string, number, string] => [
    g['y'] ?? '',
    Number(g['m']),
    g['d'] ?? '',
  ];
  const named = (g: Record<string, string>): [string, number, string] => [
    g['y'] ?? '',
    month(g['month'] ?? ''),
    g['d'] ?? '',
  ];
  const make = (source: string, read: DatePattern['read']): DatePattern => ({
    pattern: new RegExp(`(?<![\\p{L}\\p{N}])${source}(?![\\p{N}])`, 'gu'),
    read,
  });
  const iso = make('(?<y>\\d{4})-(?<m>\\d{2})-(?<d>\\d{2})', numbered);
  if (locale === 'tr') {
    return [
      iso,
      make('(?<d>\\d{1,2})([./])(?<m>\\d{1,2})\\2(?<y>\\d{4})', numbered),
      make(`(?<d>\\d{1,2}) (?<month>${names}) (?<y>\\d{4})`, named),
    ];
  }
  const ordinal = '(?:st|nd|rd|th)?';
  return [
    iso,
    make('(?<m>\\d{1,2})/(?<d>\\d{1,2})/(?<y>\\d{4})', numbered),
    make(`(?<month>${names})\\.? (?<d>\\d{1,2})${ordinal},? (?<y>\\d{4})`, named),
    make(`(?<d>\\d{1,2})${ordinal} (?:of )?(?<month>${names})\\.?,? (?<y>\\d{4})`, named),
  ];
}

/** The dates a text holds, as `YYYY-MM-DD`, and the text without them. */
function takeDates(text: string, locale: Locale): { dates: string[]; rest: string } {
  const dates: string[] = [];
  let rest = foldText(text, locale).replace(UUID, ' ');
  for (const { pattern, read } of datePatterns(locale)) {
    rest = rest.replace(pattern, (...args: unknown[]) => {
      const [year, month, day] = read(args.at(-1) as Record<string, string>);
      dates.push(`${year}-${String(month).padStart(2, '0')}-${day.padStart(2, '0')}`);
      return ' | ';
    });
  }
  return { dates, rest };
}

const NUMBER: Readonly<Record<Locale, { shape: RegExp; group: string; decimal: string }>> = {
  tr: { shape: /^(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?$/, group: '.', decimal: ',' },
  en: { shape: /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/, group: ',', decimal: '.' },
};

/** Not a part of a word, a code (`REQ-0012`), a time or a range. */
function standsAlone(text: string, from: number, to: number): boolean {
  const joins = (char: string | undefined) => char !== undefined && '-./:,_'.includes(char);
  const before = text[from - 1];
  const after = text[to];
  if (isWord(before) || isWord(after)) return false;
  if (joins(before) && isWord(text[from - 2])) return false;
  return !(joins(after) && isWord(text[to + 1]));
}

function numberPresent(text: string, value: number, locale: Locale): boolean {
  const { rest } = takeDates(text, locale);
  const { shape, group, decimal } = NUMBER[locale];
  return [...rest.matchAll(/\d+(?:[.,]\d+)*/g)].some((match) => {
    const token = match[0];
    if (!shape.test(token) || /^0\d/.test(token)) return false;
    if (!standsAlone(rest, match.index, match.index + token.length)) return false;
    return Number(token.replaceAll(group, '').replace(decimal, '.')) === value;
  });
}

/**
 * A number, a date (`YYYY-MM-DD`) or a name, written as the language of `locale` writes it. With
 * `exactCase` a name has to be written with the case it has.
 */
export function factPresent(
  text: string,
  value: number | string,
  locale: Locale,
  { exactCase = false }: { exactCase?: boolean } = {},
): boolean {
  if (typeof value === 'number') return numberPresent(text, value, locale);
  if (ISO_DATE.test(value)) return takeDates(text, locale).dates.includes(value);
  return exactCase
    ? whole(plain(text), plain(value))
    : whole(foldText(text, locale), foldText(value, locale));
}
