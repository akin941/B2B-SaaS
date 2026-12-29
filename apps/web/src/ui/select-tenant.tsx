import type { MembershipId } from '@aibos/contracts';
import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { HOME, safeRedirect } from '../routes/redirect.ts';
import type { Failure } from '../state/store.ts';
import { useAnnounce, useApp, useSlow, useStoreState } from './context.tsx';
import { Heading, Notice, Standalone } from './parts.tsx';

export function SelectTenantScreen() {
  const { store, translator } = useApp();
  const { t } = translator;
  const router = useRouter();
  const redirect = useRouterState({
    select: (state) => (state.location.search as { redirect?: unknown }).redirect,
  });
  const { session, pending, failure } = useStoreState();
  const [chosen, setChosen] = useState<MembershipId | null>(null);
  /** A check that got no answer is kept here: nothing was changed, so the store has no failure. */
  const [check, setCheck] = useState<'none' | 'busy' | 'still' | Failure>('none');
  const problem = failure ?? (typeof check === 'object' ? check : null);
  /** What was there when the screen opened is not of this screen: the store drops it at once. */
  const seen = useRef(problem);
  const notice = useRef<HTMLDivElement>(null);
  const switching = pending === 'select';
  const slow = useSlow(switching);
  const waiting = slow ? [t('tenant.switching'), t('common.slow')] : [t('tenant.switching')];
  useAnnounce(
    switching
      ? waiting.join(' ')
      : check === 'busy'
        ? t('tenant.checking')
        : check === 'still'
          ? t('tenant.stillNone')
          : null,
  );

  useEffect(() => {
    store.clearFailure();
    // The list as it is now, not as it was at the sign-in.
    void store.revalidate();
  }, [store]);
  // Whatever failed, a switch, a sign-out or a check, the focus goes to the notice and reads it.
  useEffect(() => {
    if (problem && problem !== seen.current) notice.current?.focus();
    seen.current = problem;
  }, [problem]);

  if (session.kind !== 'signed-in') return null;
  const { memberships, activeMembershipId, person } = session.view;

  const open = async (membershipId: MembershipId) => {
    if (pending !== null) return;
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

  const checkAgain = async () => {
    if (check === 'busy') return;
    setCheck('busy');
    const asked = await store.revalidate();
    if (typeof asked === 'object') setCheck(asked);
    else setCheck(asked === 'answered' ? 'still' : 'none');
  };

  const signOut = (
    <button
      type="button"
      className="button"
      aria-disabled={pending !== null || undefined}
      aria-busy={pending === 'sign-out' || undefined}
      onClick={() => void store.signOut()}
    >
      {pending === 'sign-out' ? t('common.signingOut') : t('common.signOut')}
    </button>
  );
  const signedInAs = (
    <p className="signed-in-as">{t('tenant.signedInAs', { email: person.email })}</p>
  );

  if (memberships.length === 0) {
    return (
      <Standalone>
        <Heading>{t('tenant.noneTitle')}</Heading>
        <p className="lead">{t('tenant.none')}</p>
        {problem ? (
          <Notice kind="error" ref={notice}>
            <p>{translator.failure(problem)}</p>
          </Notice>
        ) : check === 'still' ? (
          <Notice kind="info">
            <p>{t('tenant.stillNone')}</p>
          </Notice>
        ) : null}
        {signedInAs}
        <div className="actions">
          <button
            type="button"
            className="button button-primary"
            aria-disabled={check === 'busy' || undefined}
            aria-busy={check === 'busy' || undefined}
            onClick={() => void checkAgain()}
          >
            {check === 'busy' ? t('tenant.checking') : t('tenant.checkAgain')}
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
      {/* Opened from the shell: the way back and the way out come before a list of any length. */}
      {activeMembershipId === null ? null : (
        <div className="actions actions-spread actions-above">
          {/* `from`: this link is still drawn while the router has left its page. */}
          <Link to="/" from="/" className="text-link">
            {t('tenant.back')}
          </Link>
          {signOut}
        </div>
      )}
      {failure ? (
        <Notice kind="error" ref={notice}>
          <p>{translator.failure(failure)}</p>
        </Notice>
      ) : null}
      <ul className="choices">
        {memberships.map(({ id, tenant }) => {
          const opening = switching && chosen === id;
          return (
            <li key={id}>
              <button
                type="button"
                className="choice"
                aria-current={id === activeMembershipId ? 'true' : undefined}
                aria-disabled={pending !== null || undefined}
                aria-busy={opening || undefined}
                onClick={() => void open(id)}
              >
                <span className="choice-name">{tenant.name}</span>
                <span className="choice-slug">{tenant.slug}</span>
                {id === activeMembershipId ? (
                  <span className="badge">{t('tenant.current')}</span>
                ) : null}
                <span className="choice-arrow" aria-hidden="true" />
                {opening ? (
                  <span className="choice-progress">
                    <span className="spinner" aria-hidden="true" />
                    <span>{t('tenant.switching')}</span>
                    {slow ? <span className="loading-slow">{t('common.slow')}</span> : null}
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
      {signedInAs}
      {activeMembershipId === null ? (
        <div className="actions actions-spread">
          <span />
          {signOut}
        </div>
      ) : null}
    </Standalone>
  );
}
