/** The small pieces that several screens share. */
import { useMatch } from '@tanstack/react-router';
import { useEffect, useId, useLayoutEffect, useRef, type ReactNode, type Ref } from 'react';
import { LOCALES } from '../i18n/index.ts';
import { useAnnounce, useApp, useSlow } from './context.tsx';

/**
 * The one `h1` of a screen. It names the document, and after a navigation it takes the focus, so
 * that a keyboard or a screen reader continues at the new screen. Not at the first screen: there the
 * first Tab goes to the start of the page.
 */
export function Heading({ children }: { readonly children: string }) {
  const { shown } = useApp();
  // The path of the route that draws this heading: it stays with its screen.
  const path = useMatch({ strict: false, select: (match) => match.pathname });
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // The title names the screen and nothing about the person or the tenant.
    document.title = children;
  }, [children]);
  useEffect(() => {
    if (shown.path !== null && shown.path !== path) heading.current?.focus();
    shown.path = path;
  }, [path, shown]);
  return (
    <h1 ref={heading} tabIndex={-1}>
      {children}
    </h1>
  );
}

export function LanguageSwitch() {
  const { translator, setLocale } = useApp();
  const { t } = translator;
  return (
    <div className="language" role="group" aria-label={t('language.label')}>
      {LOCALES.map((locale) => (
        <button
          key={locale}
          type="button"
          lang={locale}
          aria-pressed={translator.locale === locale}
          onClick={() => {
            setLocale(locale);
          }}
        >
          {t(`language.${locale}`)}
        </button>
      ))}
    </div>
  );
}

export function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect width="24" height="24" rx="6" />
      <path d="M6 7.5h12M6 12h12M6 16.5h7" />
    </svg>
  );
}

export function Brand() {
  const { translator } = useApp();
  return (
    <span className="brand">
      <BrandMark />
      <span className="brand-name">{translator.t('app.name')}</span>
    </span>
  );
}

/**
 * A message in a box. The sign before it says its kind without colour. One that is given a `ref`
 * takes the focus and is read then; `alert` is for one that nothing moves the focus to.
 */
export function Notice({
  kind,
  title,
  children,
  ref,
  alert = false,
}: {
  readonly kind: 'error' | 'info';
  readonly title?: string;
  readonly children: ReactNode;
  readonly ref?: Ref<HTMLDivElement>;
  readonly alert?: boolean;
}) {
  const text = useId();
  // A notice can go while it has the focus, when the window is back and the session answers. The
  // focus goes to the heading then, not to nothing. Before the box is removed, so it can be asked.
  useLayoutEffect(
    () => () => {
      const box = document.getElementById(text)?.parentElement;
      if (box && box === document.activeElement) document.querySelector('h1')?.focus();
    },
    [text],
  );
  return (
    <div
      className={`notice notice-${kind}`}
      ref={ref}
      tabIndex={ref ? -1 : undefined}
      role={alert ? 'alert' : ref ? 'group' : undefined}
      aria-labelledby={ref && !alert ? text : undefined}
    >
      <svg className="notice-sign" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
        <circle cx="10" cy="10" r="8.25" />
        <path d={kind === 'error' ? 'M10 5.75v5M10 13.75v.5' : 'M10 9.25v5M10 5.75v.5'} />
      </svg>
      <div className="notice-text" id={text}>
        {title === undefined ? null : <p className="notice-title">{title}</p>}
        {children}
      </div>
    </div>
  );
}

/** Says that something is loading, and after a while that it takes long. */
export function Loading() {
  const { translator } = useApp();
  const { t } = translator;
  const slow = useSlow(true);
  useAnnounce(slow ? `${t('common.loading')} ${t('common.slow')}` : t('common.loading'));
  return (
    <div className="loading">
      <span className="spinner" aria-hidden="true" />
      <span>{t('common.loading')}</span>
      {slow ? <span className="loading-slow">{t('common.slow')}</span> : null}
    </div>
  );
}

/** A screen outside the shell: the brand, the language and one card. */
export function Standalone({ children }: { readonly children: ReactNode }) {
  return (
    <div className="standalone">
      <header className="standalone-bar">
        <Brand />
        <LanguageSwitch />
      </header>
      <main id="content" className="standalone-main">
        <div className="card standalone-card">{children}</div>
      </main>
    </div>
  );
}
