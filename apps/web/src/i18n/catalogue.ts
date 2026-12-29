/** The shape of a catalogue: the keys of the Turkish one. */
import type { tr } from './tr.ts';

/** Forms by the plural category of `count`; both languages have these two. */
interface Plural {
  readonly one: string;
  readonly other: string;
}

export type MessageKey = keyof typeof tr;
export type Catalogue = {
  readonly [Key in MessageKey]: (typeof tr)[Key] extends string ? string : Plural;
};
