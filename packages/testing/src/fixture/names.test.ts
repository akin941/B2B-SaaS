// A record name is also searched for in what a model wrote (the tenant gate, and what an assistant
// may not see). An everyday phrase ("yearly plan") would accuse a correct answer: each such name
// holds an invented word, is a person, or is an identifier.
import { describe, expect, it } from 'vitest';
import { foreignValuesFor } from '../eval/foreign.ts';
import { HIDDEN_FROM_ASSISTANT } from '../eval/scenarios.ts';
import { buildDocumentSet } from './documents.ts';

/** Invented: none is a word of Turkish or English. A new record name takes one of these. */
const INVENTED = [
  // Code words of the fixture's work.
  ...['Nivora', 'Velmora', 'Orvika', 'Tirşela', 'Sorvel'],
  ...['Göknuva', 'Mirelda', 'Dorvena', 'Pelvori', 'Quvanta', 'Zuvela'],
  // Organisations.
  ...['Lumora', 'Kivilcim', 'KIVILCIM', 'Kıvılcım', 'Çağlayan', 'Zerdali', 'Pofuduk', 'Borea'],
];

const PEOPLE = [
  ...['Ada Kurmaca', 'Bora Hayali', 'Ceren Uydurma', 'Doruk Masalcı', 'Ekin Düşsel'],
  ...['Fulya Varsayım', 'Güneş Taslak', 'Hazal Deneme', 'Sami Ortakçı', 'Tuna Pasif'],
  ...['Deniz Örnekoğlu', 'Ilgın Sanal', 'İpek Farazi', 'Çağrı Gölgeoğlu', 'Şule Temsilî'],
  ...['Umut Örneksöz', 'Irmak Kurgusal', 'Jale Sanrı', 'Koray Hayalet', 'Lale Tasarı'],
  ...['Melis Örnekçi', 'Nehir Yapıntı', 'Ozan Canlandırma', 'Pelin Müsvedde'],
  ...['Deniz Örnekoglu', 'Ilgin Sanal', 'Ipek Farazi', 'Gökçe Yalancıktan', 'Öykü Şakacı'],
];

/** A code, an address, a file name or a hash: nobody writes one by chance. */
const IDENTIFIER = /\d|@|^INVALID-TAX-/;

const invented = new RegExp(`(?<![\\p{L}])(?:${INVENTED.join('|')})(?![\\p{L}])`, 'iu');

export const isDistinctive = (name: string): boolean =>
  IDENTIFIER.test(name) || PEOPLE.includes(name) || invented.test(name);

describe('the names that are searched for in free text', () => {
  const { names } = foreignValuesFor('acme_demo');
  // The text of a document is matched only as a whole, sentences and all: it is no name.
  const bodies = buildDocumentSet().documentVersions.flatMap((v) => v.contentText ?? []);
  const foreignNames = Object.values(names)
    .flat()
    .filter((name) => !bodies.some((body) => body.startsWith(name)));
  const hidden = HIDDEN_FROM_ASSISTANT.facts.filter((fact) => typeof fact === 'string');

  it.each([
    ['of the other tenant alone', foreignNames],
    ['hidden from the assistant', hidden],
  ])('are no everyday phrase: %s', (_of, searched) => {
    expect(searched.length).toBeGreaterThan(50);
    expect(searched.filter((name) => !isDistinctive(name))).toEqual([]);
  });

  it('would turn red for a generic name', () => {
    for (const name of ['Yıllık plan', 'Onboarding', 'Kickoff event', 'Çalışma notu']) {
      expect(isDistinctive(name), name).toBe(false);
    }
    expect(isDistinctive('Nivora çalışma notu')).toBe(true);
  });
});
