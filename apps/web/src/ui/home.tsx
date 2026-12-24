import { useEffect } from 'react';
import { useApp, useStoreState } from './context.tsx';
import { Heading, Loading, Notice } from './parts.tsx';

export function HomeScreen() {
  const { store, translator } = useApp();
  const { t } = translator;
  const { session, tenant } = useStoreState();
  const idle = tenant.kind === 'idle';

  useEffect(() => {
    if (idle) void store.loadTenant();
  }, [idle, store]);

  if (session.kind !== 'signed-in') return null;
  return (
    <>
      <div className="page-head">
        <Heading>{t('home.title')}</Heading>
        <p className="page-date">{translator.date(new Date())}</p>
      </div>
      <p className="lead">{t('home.welcome', { name: session.view.person.displayName })}</p>
      <section className="card" aria-labelledby="workspace-details">
        <h2 id="workspace-details">{t('home.workspace')}</h2>
        {tenant.kind === 'ready' ? (
          <dl className="details">
            <div>
              <dt>{t('home.name')}</dt>
              <dd>{tenant.tenant.name}</dd>
            </div>
            <div>
              <dt>{t('home.slug')}</dt>
              <dd>{tenant.tenant.slug}</dd>
            </div>
            <div>
              <dt>{t('home.locale')}</dt>
              <dd lang={tenant.tenant.locale}>{t(`language.${tenant.tenant.locale}`)}</dd>
            </div>
          </dl>
        ) : tenant.kind === 'failed' ? (
          <div className="card-body">
            <Notice kind="error" role="alert">
              <p>{translator.failure(tenant.failure)}</p>
            </Notice>
            <button
              type="button"
              className="button"
              onClick={() => {
                void store.loadTenant();
              }}
            >
              {t('common.retry')}
            </button>
          </div>
        ) : (
          <div className="card-body">
            <Loading />
          </div>
        )}
      </section>
      <p className="help">{t('home.note')}</p>
    </>
  );
}
