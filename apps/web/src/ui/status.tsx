/** The screens that are no page of the app: loading, no server, a crash, an address of nothing. */
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import type { Failure } from '../state/store.ts';
import { useAnnounce, useApp } from './context.tsx';
import { Heading, Loading, Notice, Standalone } from './parts.tsx';

export function Splash() {
  return (
    <main id="content" className="splash">
      <Loading />
    </main>
  );
}

export function Unreachable({
  failure,
  trying,
}: {
  readonly failure: Failure;
  readonly trying: boolean;
}) {
  const { store, translator, shown } = useApp();
  const { t } = translator;
  const notice = useRef<HTMLDivElement>(null);
  const [refusals, setRefusals] = useState(0);
  // The first time nothing moves the focus to the notice; after a retry the focus reads it.
  useAnnounce(trying ? t('common.loading') : refusals === 0 ? translator.failure(failure) : null);
  useEffect(() => {
    if (refusals > 0) notice.current?.focus();
  }, [refusals]);

  const retry = async () => {
    if (trying) return;
    // Whatever screen comes after this one is where the person continues: its heading gets the
    // focus, even at the same address.
    shown.path = '';
    await store.load();
    if (store.get().session.kind === 'unreachable') setRefusals((count) => count + 1);
  };

  return (
    <Standalone>
      <Heading>{t('unreachable.title')}</Heading>
      <Notice kind="error" ref={notice}>
        <p>{translator.failure(failure)}</p>
      </Notice>
      <button
        type="button"
        className="button button-primary"
        aria-disabled={trying || undefined}
        aria-busy={trying || undefined}
        onClick={() => void retry()}
      >
        {t('common.retry')}
      </button>
    </Standalone>
  );
}

export function Crash() {
  const { translator } = useApp();
  const { t } = translator;
  return (
    <Standalone>
      <Heading>{t('crash.title')}</Heading>
      <p className="lead">{t('crash.body')}</p>
      <button
        type="button"
        className="button button-primary"
        onClick={() => {
          location.reload();
        }}
      >
        {t('crash.reload')}
      </button>
    </Standalone>
  );
}

export function NotFound() {
  const { translator } = useApp();
  const { t } = translator;
  return (
    <>
      <div className="page-head">
        <Heading>{t('notFound.title')}</Heading>
      </div>
      <p className="lead">{t('notFound.body')}</p>
      <p>
        <Link to="/" className="button">
          {t('notFound.home')}
        </Link>
      </p>
    </>
  );
}
