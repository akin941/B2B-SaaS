/** What every screen reads: the state, the texts and the choice of language. */
import { createContext, use, useEffect, useState, useSyncExternalStore } from 'react';
import type { Locale, Translator } from '../i18n/index.ts';
import type { State, Store } from '../state/store.ts';

export interface AppContextValue {
  readonly store: Store;
  readonly translator: Translator;
  readonly setLocale: (locale: Locale) => void;
  /** Puts a text into the live region of the app; an empty one empties it. */
  readonly announce: (text: string) => void;
  /** The path whose heading was last shown: at the next one the heading gets the focus. */
  readonly shown: { path: string | null };
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const value = use(AppContext);
  if (!value) throw new Error('no AppContext');
  return value;
}

/**
 * Has a screen reader say `text` while it applies. A region that appears together with its text is
 * often not read out, so there is one region that stays, and only its content changes.
 */
export function useAnnounce(text: string | null): void {
  const { announce } = useApp();
  useEffect(() => {
    if (text === null) return;
    announce(text);
    return () => {
      announce('');
    };
  }, [text, announce]);
}

export function useStoreState(): State {
  const { store } = useApp();
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

export const SLOW_AFTER_MS = 4000;

/** Whether what is `active` has been so for long enough to say something about it. */
export function useSlow(active: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => {
      setSlow(true);
    }, SLOW_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [active]);
  return active && slow;
}

const watchNetwork = (changed: () => void): (() => void) => {
  addEventListener('online', changed);
  addEventListener('offline', changed);
  return () => {
    removeEventListener('online', changed);
    removeEventListener('offline', changed);
  };
};

export const useOnline = (): boolean =>
  useSyncExternalStore(
    watchNetwork,
    () => navigator.onLine,
    () => true,
  );
