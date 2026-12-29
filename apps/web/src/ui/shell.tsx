/** Header, navigation and content of every screen of a signed-in person with a tenant. */
import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { NAVIGATION } from '../navigation.ts';
import { activeMembership } from '../state/store.ts';
import { useAnnounce, useApp, useOnline, useStoreState } from './context.tsx';
import { Brand, LanguageSwitch, Notice } from './parts.tsx';
import { UserMenu } from './user-menu.tsx';

export function Shell() {
  const { store, translator } = useApp();
  const { t } = translator;
  const { session, failure } = useStoreState();
  const online = useOnline();
  useAnnounce(online ? null : translator.t('common.offline'));
  const path = useRouterState({ select: (state) => state.location.pathname });
  // A notice of a failure belongs to the page where it happened.
  useEffect(() => {
    store.clearFailure();
  }, [path, store]);
  // A switch that succeeds after the person left the switcher draws `main` anew, and with it goes
  // the heading that had the focus.
  const epoch = session.kind === 'signed-in' ? session.epoch : 0;
  const drawn = useRef(epoch);
  useEffect(() => {
    if (drawn.current === epoch) return;
    drawn.current = epoch;
    if (document.activeElement === document.body) document.querySelector('h1')?.focus();
  }, [epoch]);
  if (session.kind !== 'signed-in') return null;
  const { view } = session;
  const membership = activeMembership(view);
  if (!membership) return null;

  return (
    <div className="shell">
      <a
        className="skip-link"
        href="#content"
        onClick={(event) => {
          // The address stays as it is: only the focus moves.
          event.preventDefault();
          document.getElementById('content')?.focus();
        }}
      >
        {t('common.skipToContent')}
      </a>
      <header className="topbar">
        <div className="topbar-grid">
          <Brand />
          <div className="workspace">
            <span className="workspace-label">{t('shell.workspace')}</span>
            <span className="workspace-name" title={membership.tenant.name}>
              {membership.tenant.name}
            </span>
            {view.memberships.length > 1 ? (
              <Link
                to="/select-tenant"
                className="workspace-switch"
                aria-label={t('shell.switchWorkspaceLabel')}
              >
                {t('shell.switchWorkspace')}
              </Link>
            ) : null}
          </div>
          <LanguageSwitch />
          <UserMenu person={view.person} />
        </div>
      </header>
      <nav className="sidebar" aria-label={t('shell.navigation')}>
        <ul>
          {NAVIGATION.map((entry) => (
            <li key={entry.id}>
              <Link to={entry.path} activeOptions={{ exact: true }}>
                {t(entry.labelKey)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {/* Keyed: nothing that was on the screen survives a change of tenant. */}
      <main id="content" className="content" tabIndex={-1} key={epoch}>
        {online ? null : (
          <Notice kind="info">
            <p>{t('common.offline')}</p>
          </Notice>
        )}
        {failure ? (
          <Notice kind="error" alert>
            <p>{translator.failure(failure)}</p>
          </Notice>
        ) : null}
        <Outlet />
      </main>
    </div>
  );
}
