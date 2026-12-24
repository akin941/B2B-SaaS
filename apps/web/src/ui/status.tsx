/** The screens that are no page of the app: loading, no server, a crash, an address of nothing. */
import { Link } from '@tanstack/react-router';
import type { Failure } from '../state/store.ts';
import { useApp } from './context.tsx';
import { Heading, Loading, Notice, Standalone } from './parts.tsx';

export function Splash() {
  return (
    <div className="splash">
      <Loading />
    </div>
  );
}

export function Unreachable({ failure }: { readonly failure: Failure }) {
  const { store, translator } = useApp();
  const { t } = translator;
  return (
    <Standalone>
      <Heading>{t('unreachable.title')}</Heading>
      <Notice kind="error" role="alert">
        <p>{translator.failure(failure)}</p>
      </Notice>
      <button type="button" className="button button-primary" onClick={() => void store.load()}>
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
