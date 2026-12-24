/** The entries of the navigation. Only screens that exist are listed. */
import type { MessageKey } from './i18n/index.ts';

export interface NavigationEntry {
  readonly id: string;
  readonly labelKey: MessageKey;
  readonly path: '/';
  /** Entries are hidden by permission from A2-07 on; until then nothing reads this. */
  readonly permission?: string;
}

export const NAVIGATION: readonly NavigationEntry[] = [
  { id: 'home', labelKey: 'nav.home', path: '/' },
];
