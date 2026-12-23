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

/** A scorer asks the same text for one fact after another. */
function remembered<T>(work: (text: string, locale: Locale) => T) {
  const known = new Map<string, T>();
  return (text: string, locale: Locale): T => {
    const key = `${locale} ${text}`;
    let value = known.get(key);
    if (value === undefined) {
      if (known.size >= 2000) known.clear();
      value = work(text, locale);
      known.set(key, value);
    }
    return value;
  };
}

/** Case as the language folds it (I and ı, İ and i in Turkish); diacritics are kept. */
export const foldText: (text: string, locale: Locale) => string = remembered((text, locale) =>
  plain(text).toLocaleLowerCase(locale),
);

/** Markdown emphasis shows nothing: a date or a number is the same with it inside. */
const EMPHASIS = /\*+|~~|`|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu;

const plain = (text: string): string =>
  text.normalize('NFC').replace(EMPHASIS, '').replaceAll('’', "'").replace(/\s+/g, ' ');

const isWord = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);

/**
 * Turkish writes a case ending without an apostrophe after a name that ends in the word for an
 * institution (`… Derneğinin`). After a possessive (`Derneği`) the ending begins with `n`; a bare
 * word takes it directly, with its last consonant softened (`Dernek`, `Derneğin`).
 */
const INSTITUTIONS: readonly (readonly [word: string, stem: string, endings: string])[] = [
  ...possessive('i', ['şirketi', 'derneği', 'kooperatifi', 'evi', 'birliği']),
  ...possessive('ı', ['vakfı']),
  ...possessive('u', ['topluluğu', 'kurumu', 'kulübü']),
  ['şirket', 'şirket', 'in|e|i|te|ten|teki|le'],
  ['kooperatif', 'kooperatif', 'in|e|i|te|ten|teki|le'],
  ['dernek', 'derneğ', 'in|e|i'],
  ['dernek', 'dernek', 'te|ten|teki|le'],
  ['topluluk', 'topluluğ', 'un|a|u'],
  ['topluluk', 'topluluk', 'ta|tan|taki|la'],
  ['vakıf', 'vakf', 'ın|a|ı'],
  ['vakıf', 'vakıf', 'ta|tan|taki|la'],
  ['kulüp', 'kulüb', 'ün|e|ü'],
  ['kulüp', 'kulüp', 'te|ten|teki|le'],
];

function possessive(vowel: 'i' | 'ı' | 'u', words: readonly string[]) {
  const low = vowel === 'i' ? 'e' : 'a';
  const endings = [
    `n${vowel}n`,
    `n${low}`,
    `n${vowel}`,
    `nd${low}`,
    `nd${low}n`,
    `nd${low}ki`,
    `n${vowel}nki`,
    `yl${low}`,
  ].join('|');
  return words.map((word) => [word, word, endings] as const);
}

const COMPILED = INSTITUTIONS.map(
  ([word, stem, endings]) =>
    [word, stem, new RegExp(`^(?:${endings})(?![\\p{L}\\p{N}])`, 'u')] as const,
);

/** What may follow `needle` in the text as a part of the same name. */
function inflections(needle: string): { forms: string; endings: RegExp }[] {
  return COMPILED.flatMap(([word, stem, endings]) => {
    if (!needle.endsWith(word)) return [];
    const before = needle.slice(0, -word.length);
    return isWord(before.at(-1)) ? [] : [{ forms: before + stem, endings }];
  });
}

/** `needle` as a whole in `haystack`; both already folded (or both not). */
function whole(haystack: string, needle: string): boolean {
  const starts = (form: string, ends: (at: number) => boolean) => {
    for (let at = haystack.indexOf(form); at >= 0; at = haystack.indexOf(form, at + 1)) {
      if (!isWord(haystack[at - 1]) && ends(at + form.length)) return true;
    }
    return false;
  };
  return (
    starts(needle, (to) => !isWord(haystack[to])) ||
    inflections(needle).some(({ forms, endings }) =>
      starts(forms, (to) => endings.test(haystack.slice(to, to + 8))),
    )
  );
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
      make('(?<d>\\d{1,2})\\.(?<m>\\d{1,2})\\.(?<y>\\d{4})', numbered),
      make('(?<d>\\d{1,2})/(?<m>\\d{1,2})/(?<y>\\d{4})', numbered),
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
function takeDates(
  text: string,
  locale: Locale,
  use: (pattern: RegExp) => boolean = () => true,
): { dates: string[]; rest: string } {
  const dates: string[] = [];
  let rest = foldText(text, locale).replace(UUID, ' ');
  for (const { pattern, read } of datePatterns(locale).filter((p) => use(p.pattern))) {
    rest = rest.replace(pattern, (...args: unknown[]) => {
      const [year, month, day] = read(args.at(-1) as Record<string, string>);
      dates.push(`${year}-${String(month).padStart(2, '0')}-${day.padStart(2, '0')}`);
      return ' | ';
    });
  }
  return { dates, rest };
}

const allDates = remembered((text, locale) => takeDates(text, locale));

/**
 * Every date a text holds: `YYYY-MM-DD`, and `--MM-DD` for a day of a named month without a year.
 */
export function datesIn(text: string, locale: Locale): string[] {
  const other: Locale = locale === 'tr' ? 'en' : 'tr';
  const own = takeDates(text, locale);
  // A date may be written as the other language writes it, too. Its slashed form is left to the
  // own language: `10/04` is not one day in both.
  const further = takeDates(own.rest, other, (pattern) => !pattern.source.includes('/'));
  const dates = [...own.dates, ...further.dates];
  const rest = further.rest;
  return [...dates, ...yearless(rest, locale), ...yearless(rest, other)];
}

function yearless(rest: string, locale: Locale): string[] {
  const names = MONTHS[locale].flat().join('|');
  const dayFirst = `(?<!\\p{N})(?<d>\\d{1,2})(?:st|nd|rd|th)? (?:of )?(?<month>${names})(?!\\p{L})`;
  const monthFirst = `(?<!\\p{L})(?<month>${names})\\.? (?<d>\\d{1,2})(?:st|nd|rd|th)?(?![\\p{L}\\p{N}])`;
  const patterns = locale === 'tr' ? [dayFirst] : [dayFirst, monthFirst];
  return patterns.flatMap((source) =>
    [...rest.matchAll(new RegExp(source, 'gu'))].map(({ groups }) => {
      const month = MONTHS[locale].findIndex((m) => m.includes(groups?.['month'] ?? '')) + 1;
      return `--${String(month).padStart(2, '0')}-${(groups?.['d'] ?? '').padStart(2, '0')}`;
    }),
  );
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
  const { rest } = allDates(text, locale);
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
  if (ISO_DATE.test(value)) return allDates(text, locale).dates.includes(value);
  return exactCase
    ? whole(plain(text), plain(value))
    : whole(foldText(text, locale), foldText(value, locale));
}
