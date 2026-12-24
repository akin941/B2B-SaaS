/**
 * Texts, numbers and dates of the two languages. A small module of our own behind `t()`: an i18n
 * library comes with tenant terminology (B5), and the call sites stay as they are.
 */
import type { Failure } from '../state/store.ts';
import type { Catalogue, MessageKey } from './catalogue.ts';
import { en } from './en.ts';
import { tr } from './tr.ts';

export type { Catalogue, MessageKey };

export const LOCALES = ['tr', 'en'] as const;
export type Locale = (typeof LOCALES)[number];

export const CATALOGUES: Readonly<Record<Locale, Catalogue>> = { tr, en };

export type Params = Readonly<Record<string, string | number>>;

/** `i` and `ı` are two letters in Turkish: the case is changed by the rules of the language. */
export const upper = (text: string, locale: Locale): string => text.toLocaleUpperCase(locale);
export const lower = (text: string, locale: Locale): string => text.toLocaleLowerCase(locale);

export interface Translator {
  readonly locale: Locale;
  /** Throws for a key or a parameter that is not there: a test renders every screen. */
  readonly t: (key: MessageKey, params?: Params) => string;
  readonly date: (value: Date) => string;
  readonly number: (value: number) => string;
  /** What to say about a failure; the request id where only the support can tell more. */
  readonly failure: (failure: Failure) => string;
}

export function createTranslator(locale: Locale): Translator {
  const catalogue = CATALOGUES[locale];
  const plural = new Intl.PluralRules(locale);
  const numbers = new Intl.NumberFormat(locale);
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'full' });

  const t = (key: MessageKey, params: Params = {}): string => {
    const message = (catalogue as Partial<Catalogue>)[key];
    if (message === undefined) throw new Error(`no message ${key} in ${locale}`);
    let text: string;
    if (typeof message === 'string') text = message;
    else {
      const { count } = params;
      if (typeof count !== 'number') throw new Error(`message ${key} needs a count`);
      text = plural.select(count) === 'one' ? message.one : message.other;
    }
    return text.replaceAll(/\{(\w+)\}/g, (_, name: string) => {
      const value = params[name];
      if (value === undefined) throw new Error(`message ${key} needs ${name}`);
      return typeof value === 'number' ? numbers.format(value) : value;
    });
  };

  return {
    locale,
    t,
    date: (value) => dates.format(value),
    number: (value) => numbers.format(value),
    failure: (failure) => {
      if (failure.kind !== 'server') return t(`error.${failure.kind}`);
      const { code, requestId, retryAfterSeconds } = failure;
      if (code === 'RATE_LIMITED' && retryAfterSeconds !== undefined) {
        return t('error.rateLimitedFor', { count: retryAfterSeconds });
      }
      const key = `error.${code}`;
      return t(Object.hasOwn(catalogue, key) ? (key as MessageKey) : 'error.unknown', {
        requestId,
      });
    },
  };
}

/** The only thing this app keeps in the browser: which language the person chose. */
export const LOCALE_STORAGE_KEY = 'aibos.locale';

const isLocale = (value: unknown): value is Locale => LOCALES.includes(value as Locale);

/** The choice of the person, else the default of the installation. */
export function chosenLocale(storage: Pick<Storage, 'getItem'> | null, fallback: Locale): Locale {
  try {
    const stored = storage?.getItem(LOCALE_STORAGE_KEY);
    return isLocale(stored) ? stored : fallback;
  } catch {
    // Storage can be switched off; the app works without it.
    return fallback;
  }
}

export function rememberLocale(storage: Pick<Storage, 'setItem'> | null, locale: Locale): void {
  try {
    storage?.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // As above: the choice then holds for this page only.
  }
}
