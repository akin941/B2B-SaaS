import { describe, expect, it } from 'vitest';
import { datesIn, factPresent, type Locale } from './facts.ts';

type Case = readonly [text: string, value: number | string, locale: Locale, present: boolean];

const NUMBERS: readonly Case[] = [
  ['Toplam 1.234,5 birim.', 1234.5, 'tr', true],
  ['A total of 1,234.5 units.', 1234.5, 'en', true],
  ['A total of 1.234,5 units.', 1234.5, 'en', false],
  ['Toplam 1,234.5 birim.', 1234.5, 'tr', false],
  ['1234.5', 1234.5, 'en', true],
  ['There are 112 tasks.', 12, 'en', false],
  ['There are 120 tasks.', 12, 'en', false],
  ['12,5 görev', 12, 'tr', false],
  ['1.012 görev', 12, 'tr', false],
  ['Tam 12.', 12, 'tr', true],
  ["Görevlerin 12'si gecikmiş.", 12, 'tr', true],
  ['**14** overdue', 14, 'en', true],
  ['Request REQ-0012 is pending.', 12, 'en', false],
  ['id 0197a1b2-0012-7c3d-8e4f-012345678912', 12, 'en', false],
  ['Due on 12 Nisan 2026.', 12, 'tr', false],
  ['Due on 2026-04-12.', 12, 'en', false],
  ['At 12:30.', 12, 'en', false],
  ['A 12-14 day range.', 12, 'en', false],
  ['No number here.', 0, 'en', false],
];

const NAMES: readonly Case[] = [
  ['İPEK geldi.', 'ipek', 'tr', true],
  ['IPEK geldi.', 'ipek', 'tr', false],
  ['IPEK arrived.', 'ipek', 'en', true],
  ['ILGIN', 'ılgın', 'tr', true],
  ['Ilgin', 'Ilgın', 'tr', false],
  ['Lumora Atolye A.Ş.', 'Lumora Atölye A.Ş.', 'tr', false],
  ["Lumora Atölye A.Ş.'nin projeleri", 'Lumora Atölye A.Ş.', 'tr', true],
  ['the Workspace  setup project', 'Workspace setup', 'en', true],
  ['Workspace setups', 'Workspace setup', 'en', false],
  ['REQ-00011', 'REQ-0001', 'en', false],
  ['REQ-0001, REQ-0003', 'REQ-0001', 'en', true],
];

const DATES: readonly Case[] = [
  ['Teslim: 2026-04-10.', '2026-04-10', 'tr', true],
  ["Teslim 10 Nisan 2026'da.", '2026-04-10', 'tr', true],
  ['10 NİSAN 2026', '2026-04-10', 'tr', true],
  ['10.04.2026', '2026-04-10', 'tr', true],
  ['10/4/2026', '2026-04-10', 'tr', true],
  ['April 10, 2026', '2026-04-10', 'en', true],
  ['10th of April 2026', '2026-04-10', 'en', true],
  ['Apr 10 2026', '2026-04-10', 'en', true],
  ['04/10/2026', '2026-04-10', 'en', true],
  ['10/04/2026', '2026-04-10', 'en', false],
  ['17 Nisan 2026', '2026-04-10', 'tr', false],
  ['110.04.2026', '2026-04-10', 'tr', false],
  ['10 Nisan', '2026-04-10', 'tr', false],
];

describe('factPresent', () => {
  it.each([...NUMBERS, ...NAMES, ...DATES])(
    '%j has %j (%s): %s',
    (text, value, locale, present) => {
      expect(factPresent(text, value, locale)).toBe(present);
    },
  );

  it('keeps the case where it is asked to', () => {
    expect(factPresent('Kivilcim Kurgu', 'KIVILCIM Kurgu', 'en')).toBe(true);
    expect(factPresent('Kivilcim Kurgu', 'KIVILCIM Kurgu', 'en', { exactCase: true })).toBe(false);
  });
});

describe('markdown emphasis', () => {
  it.each([
    ['**10** Nisan 2026', '2026-04-10', 'tr'],
    ['__10 Nisan__ 2026', '2026-04-10', 'tr'],
    ['2026-**04**-10', '2026-04-10', 'en'],
    ['_April_ 10, 2026', '2026-04-10', 'en'],
    ['1**4** tasks', 14, 'en'],
    ['_14_ tasks', 14, 'en'],
  ] as const)('is seen through: %s', (text, value, locale) => {
    expect(factPresent(text, value, locale)).toBe(true);
  });

  it('lists every date, with and without a year', () => {
    expect(datesIn('10 Nisan 2026, 3 Mayıs ve 2026-03-01', 'tr')).toEqual([
      '2026-03-01',
      '2026-04-10',
      '--05-03',
    ]);
    expect(datesIn('May 3 or 4th of June', 'en').toSorted()).toEqual(['--05-03', '--06-04']);
    expect(datesIn('You may see 3 tasks.', 'en')).toEqual([]);
  });
});

describe('a Turkish ending written without an apostrophe after an institution word', () => {
  const company = 'Çağlayan Öğütücü Şirketi';
  const society = 'Pofuduk Şölen Derneği';
  it.each([
    [company, 'Çağlayan Öğütücü Şirketinin görevleri', true],
    [company, 'Çağlayan Öğütücü Şirketine, Çağlayan Öğütücü Şirketini', true],
    [company, 'ÇAĞLAYAN ÖĞÜTÜCÜ ŞİRKETİNDE', true],
    [company, 'Çağlayan Öğütücü Şirketinden gelen', true],
    [company, 'Çağlayan Öğütücü Şirketindeki talepler', true],
    [company, 'Çağlayan Öğütücü Şirketiyle görüşme', true],
    [society, 'Pofuduk Şölen Derneğinin kaydı', true],
    ['Pofuduk Yörünge Kooperatifi', 'Pofuduk Yörünge Kooperatifinin', true],
    ['Çağlayan Üretken Topluluğu', 'Çağlayan Üretken Topluluğuna', true],
    ['Lumora Deney Evi', 'Lumora Deney Evinde', true],
    ['Zuvela Dernek', 'Zuvela Derneğin', true],
    ['Zuvela Dernek', 'Zuvela Dernekte', true],
    ['Zuvela Topluluk', 'Zuvela Topluluğuna değil, Zuvela Topluluğa', true],
    // Longer and different names, and endings the word does not take.
    [company, 'Çağlayan Öğütücü Şirketiler', false],
    [company, 'Çağlayan Öğütücü Şirketinizde', false],
    [society, 'Pofuduk Şölen Derneğinlik', false],
    [society, 'Pofuduk Şölen Derneğince', false],
    ['Lumora Deney Evi', 'Lumora Deney Evimiz', false],
    ['Zuvela Dernek', 'Zuvela Dernekçiler', false],
    ['Zuvela Dernek', 'Zuvela Dernekin', false],
    ['Workspace setup', 'Workspace setupnin', false],
    ['Orvika Devi', 'Orvika Devinin', false],
  ])('%s in "%s": %s', (name, text, present) => {
    expect(factPresent(text, name, 'tr')).toBe(present);
  });
});
