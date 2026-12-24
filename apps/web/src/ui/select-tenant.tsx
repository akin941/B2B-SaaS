import type { MembershipId } from '@aibos/contracts';
import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { HOME, safeRedirect } from '../routes/redirect.ts';
import { useApp, useStoreState } from './context.tsx';
import { Heading, Loading, Notice, Standalone } from './parts.tsx';

export function SelectTenantScreen() {
  const { store, translator } = useApp();
  const { t } = translator;
  const router = useRouter();
  const redirect = useRouterState({
    select: (state) => (state.location.search as { redirect?: unknown }).redirect,
  });
  const { session, pending, failure } = useStoreState();
  const [chosen, setChosen] = useState<MembershipId | null>(null);

  useEffect(() => {
    store.clearFailure();
    // The list as it is now, not as it was at the sign-in.
    void store.revalidate();
  }, [store]);

  if (session.kind !== 'signed-in') return null;
  const { memberships, activeMembershipId, person } = session.view;

  const open = async (membershipId: MembershipId) => {
    const target = safeRedirect(redirect) ?? HOME;
    if (membershipId !== activeMembershipId) {
      setChosen(membershipId);
      if (!(await store.selectTenant(membershipId))) {
        setChosen(null);
        return;
      }
    }
    router.history.push(target);
  };

  const signOut = (
    <button
      type="button"
      className="button"
      disabled={pending !== null}
      onClick={() => void store.signOut()}
    >
      {pending === 'sign-out' ? t('common.signingOut') : t('common.signOut')}
    </button>
  );
  const problem = failure ? (
    <Notice kind="error" role="alert">
      <p>{translator.failure(failure)}</p>
    </Notice>
  ) : null;

  if (memberships.length === 0) {
    return (
      <Standalone>
        <Heading>{t('tenant.noneTitle')}</Heading>
        <p className="lead">{t('tenant.none')}</p>
        {problem}
        <p className="signed-in-as">{t('tenant.signedInAs', { email: person.email })}</p>
        <div className="actions">
          <button
            type="button"
            className="button button-primary"
            onClick={() => void store.revalidate()}
          >
            {t('tenant.checkAgain')}
          </button>
          {signOut}
        </div>
      </Standalone>
    );
  }

  return (
    <Standalone>
      <Heading>{t('tenant.title')}</Heading>
      <p className="lead">{t('tenant.memberships', { count: memberships.length })}</p>
      {problem}
      <ul className="choices">
        {memberships.map(({ id, tenant }) => (
          <li key={id}>
            <button
              type="button"
              className="choice"
              aria-current={id === activeMembershipId ? 'true' : undefined}
              disabled={pending !== null}
              onClick={() => void open(id)}
            >
              <span className="choice-name">{tenant.name}</span>
              <span className="choice-slug">{tenant.slug}</span>
              {id === activeMembershipId ? (
                <span className="badge">{t('tenant.current')}</span>
              ) : null}
              <span className="choice-arrow" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      {chosen !== null && pending === 'select' ? <Loading label={t('tenant.switching')} /> : null}
      <p className="signed-in-as">{t('tenant.signedInAs', { email: person.email })}</p>
      <div className="actions actions-spread">
        {activeMembershipId === null ? (
          <span />
        ) : (
          <Link to="/" className="text-link">
            {t('tenant.back')}
          </Link>
        )}
        {signOut}
      </div>
    </Standalone>
  );
}
