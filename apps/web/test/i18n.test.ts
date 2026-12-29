import { ErrorCode } from '@aibos/contracts';
import { describe, expect, it } from 'vitest';
import {
  CATALOGUES,
  chosenLocale,
  createTranslator,
  LOCALES,
  lower,
  rememberLocale,
  upper,
  type MessageKey,
} from '../src/i18n/index.ts';
import { initials } from '../src/ui/user-menu.tsx';
import { REQUEST_ID } from './support.ts';

const forms = (message: string | { one: string; other: string }) =>
  typeof message === 'string' ? [message] : [message.one, message.other];
const placeholders = (message: string | { one: string; other: string }) =>
  [...new Set(forms(message).flatMap((text) => text.match(/\{\w+\}/g) ?? []))].sort();

describe('the catalogues', () => {
  it('have the same keys, the same placeholders and no empty text', () => {
    const keys = Object.keys(CATALOGUES.tr).sort();
    expect(keys.length).toBeGreaterThan(50);
    for (const locale of LOCALES) {
      const catalogue = CATALOGUES[locale];
      expect(Object.keys(catalogue).sort()).toEqual(keys);
      for (const key of keys as MessageKey[]) {
        const message = catalogue[key];
        expect(
          forms(message).filter((text) => text.trim() === ''),
          `${locale} ${key}`,
        ).toEqual([]);
        expect(placeholders(message), `${locale} ${key}`).toEqual(placeholders(CATALOGUES.tr[key]));
      }
    }
  });

  it('have a text for every error code of the contract', () => {
    for (const code of ErrorCode.options) {
      expect(Object.keys(CATALOGUES.tr)).toContain(`error.${code}`);
    }
  });
});

describe('t()', () => {
  it('fills in parameters and picks the plural form', () => {
    const en = createTranslator('en');
    expect(en.t('home.welcome', { name: 'Işıl' })).toBe('Welcome, Işıl.');
    expect(en.t('error.rateLimitedFor', { count: 1 })).toContain('in 1 second.');
    expect(en.t('error.rateLimitedFor', { count: 2000 })).toContain('in 2,000 seconds.');
    expect(createTranslator('tr').t('tenant.memberships', { count: 2 })).toContain('2 çalışma');
  });

  it('throws for what is not there', () => {
    const tr = createTranslator('tr');
    expect(() => tr.t('no.such.key' as MessageKey)).toThrow('no message');
    expect(() => tr.t('home.welcome')).toThrow('needs name');
    expect(() => tr.t('tenant.memberships')).toThrow('needs a count');
  });

  it('writes dates by the language', () => {
    const day = new Date(2026, 11, 24);
    expect(createTranslator('tr').date(day)).toBe('24 Aralık 2026 Perşembe');
    expect(createTranslator('en').date(day)).toBe('Thursday, December 24, 2026');
  });

  it('says what a failure means, with the request id where nothing more is known', () => {
    const tr = createTranslator('tr');
    const server = (code: string) => ({ kind: 'server' as const, code, requestId: REQUEST_ID });
    expect(tr.failure(server('TEAPOT'))).toContain(REQUEST_ID);
    expect(tr.failure(server('toString'))).toContain(REQUEST_ID);
    expect(tr.failure(server('INTERNAL'))).toContain(REQUEST_ID);
    expect(tr.failure(server('FORBIDDEN'))).toBe(tr.t('error.FORBIDDEN'));
    expect(tr.failure({ ...server('RATE_LIMITED'), retryAfterSeconds: 5 })).toContain('5 saniye');
    expect(tr.failure({ kind: 'network' })).toBe(tr.t('error.network'));
  });
});

describe('the case of Turkish letters', () => {
  it('keeps the dotted and the dotless i apart', () => {
    expect(upper('ilık', 'tr')).toBe('İLIK');
    expect(lower('IRMAK İZMİR', 'tr')).toBe('ırmak izmir');
    expect(upper('i', 'en')).toBe('I');
    expect(initials('işıl ırmak örnek', 'tr')).toBe('İÖ');
    expect(initials('ılgın', 'tr')).toBe('I');
  });
});

describe('the choice of language', () => {
  it('goes before the default of the installation, which holds otherwise', () => {
    const kept = new Map<string, string>();
    const storage = {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    };
    expect(chosenLocale(storage, 'en')).toBe('en');
    rememberLocale(storage, 'tr');
    expect(chosenLocale(storage, 'en')).toBe('tr');
    kept.set('aibos.locale', 'de');
    expect(chosenLocale(storage, 'en')).toBe('en');
    expect([...kept.keys()]).toEqual(['aibos.locale']);
  });

  it('works where the browser refuses storage', () => {
    const refusing = {
      getItem: (): string => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(chosenLocale(refusing, 'en')).toBe('en');
    expect(() => {
      rememberLocale(refusing, 'tr');
    }).not.toThrow();
    expect(chosenLocale(null, 'tr')).toBe('tr');
  });
});
