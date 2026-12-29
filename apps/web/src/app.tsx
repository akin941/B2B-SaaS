import { RouterProvider } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import { createTranslator, rememberLocale, type Locale } from './i18n/index.ts';
import type { AppRouter } from './routes/router.tsx';
import type { Store } from './state/store.ts';
import { AppContext, type AppContextValue } from './ui/context.tsx';

export function App({
  store,
  router,
  initialLocale,
  storage,
}: {
  readonly store: Store;
  readonly router: AppRouter;
  readonly initialLocale: Locale;
  readonly storage: Pick<Storage, 'setItem'> | null;
}) {
  const [locale, setLocale] = useState(initialLocale);
  const [shown] = useState<{ path: string | null }>(() => ({ path: null }));
  const [said, setSaid] = useState('');
  const value = useMemo<AppContextValue>(
    () => ({
      store,
      shown,
      announce: setSaid,
      translator: createTranslator(locale),
      setLocale: (next) => {
        rememberLocale(storage, next);
        setLocale(next);
      },
    }),
    [store, shown, locale, storage],
  );

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    // Back at this tab: whatever happened in another one is learned now.
    const back = () => {
      if (document.visibilityState === 'visible') void store.revalidate();
    };
    addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [store]);

  return (
    <AppContext value={value}>
      <RouterProvider router={router} />
      <div className="visually-hidden" role="status">
        {said}
      </div>
    </AppContext>
  );
}
