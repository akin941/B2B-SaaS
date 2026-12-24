/** The person's name, and behind it who is signed in and the way out. A disclosure, not a menu. */
import { useEffect, useRef, useState } from 'react';
import { upper, type Locale } from '../i18n/index.ts';
import { useApp, useStoreState } from './context.tsx';

/** The first letters of the first and the last name. */
export function initials(name: string, locale: Locale): string {
  const words = name.trim().split(/\s+/);
  const picked = words.length > 1 ? [words[0], words.at(-1)] : words;
  // By code point: a letter outside the basic plane is one letter.
  const first = (word = ''): string =>
    word === '' ? '' : String.fromCodePoint(word.codePointAt(0) ?? 0);
  return upper(picked.map(first).join(''), locale);
}

export function UserMenu({
  person,
}: {
  readonly person: { readonly displayName: string; readonly email: string };
}) {
  const { store, translator } = useApp();
  const { t } = translator;
  const { pending } = useStoreState();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      toggle.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div
      className="user-menu"
      ref={root}
      onBlur={(event) => {
        // Tabbing on closes it.
        const next = event.relatedTarget;
        if (next && !event.currentTarget.contains(next)) setOpen(false);
      }}
    >
      <button
        ref={toggle}
        type="button"
        className="user-toggle"
        aria-expanded={open}
        aria-controls="user-panel"
        aria-label={t('shell.account', { name: person.displayName })}
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        <span className="avatar" aria-hidden="true">
          {initials(person.displayName, translator.locale)}
        </span>
        <span className="user-name" title={person.displayName}>
          {person.displayName}
        </span>
        <span className="chevron" aria-hidden="true" />
      </button>
      <div className="user-panel" id="user-panel" hidden={!open}>
        <p className="user-panel-name">{person.displayName}</p>
        <p className="user-panel-email">{person.email}</p>
        <button
          type="button"
          className="button button-wide"
          aria-disabled={pending !== null || undefined}
          aria-busy={pending === 'sign-out' || undefined}
          onClick={() => void store.signOut()}
        >
          {pending === 'sign-out' ? t('common.signingOut') : t('common.signOut')}
        </button>
      </div>
    </div>
  );
}
