/** Every screen in every language, rendered on the server: a missing key or parameter throws. */
import { createMemoryHistory } from '@tanstack/react-router';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../src/app.tsx';
import { CATALOGUES, createTranslator, LOCALES, type MessageKey } from '../src/i18n/index.ts';
import { createAppRouter } from '../src/routes/router.tsx';
import { createStore, INITIAL, type State } from '../src/state/store.ts';
import { ConfigError } from '../src/ui/config-error.tsx';
import { controlledApi, FIRST, REQUEST_ID, tenant, view } from './support.ts';

const anonymous = (why: 'none' | 'expired'): State => ({
  ...INITIAL,
  session: { kind: 'anonymous', why },
});
const signedIn = (
  part: Partial<State> = {},
  active: typeof FIRST | null = FIRST,
  of = 2,
): State => ({
  ...INITIAL,
  session: { kind: 'signed-in', view: view(active, of), epoch: 1 },
  ...part,
});
const failed = { kind: 'server' as const, code: 'INTERNAL', requestId: REQUEST_ID };

/** name, path, state, and a text of the catalogue that the screen must show. */
const SCREENS: readonly (readonly [string, string, State, MessageKey])[] = [
  ['loading', '/', INITIAL, 'common.loading'],
  [
    'no server',
    '/',
    { ...INITIAL, session: { kind: 'unreachable', failure: { kind: 'network' }, trying: false } },
    'unreachable.title',
  ],
  ['sign-in', '/sign-in', anonymous('none'), 'signIn.intro'],
  ['sign-in after expiry', '/sign-in', anonymous('expired'), 'signIn.expired'],
  [
    'sign-in under way',
    '/sign-in',
    { ...anonymous('none'), pending: 'sign-in' },
    'signIn.submitting',
  ],
  ['tenant choice', '/select-tenant', signedIn({}, null), 'tenant.title'],
  ['tenant switcher', '/select-tenant', signedIn(), 'tenant.current'],
  ['one tenant', '/select-tenant', signedIn({}, FIRST, 1), 'tenant.back'],
  ['no tenant', '/select-tenant', signedIn({}, null, 0), 'tenant.noneTitle'],
  [
    'start page',
    '/',
    signedIn({ tenant: { kind: 'ready', tenant: tenant('first') } }),
    'home.note',
  ],
  ['start page loading', '/', signedIn({ tenant: { kind: 'loading' } }), 'common.loading'],
  [
    'start page failed',
    '/',
    signedIn({ tenant: { kind: 'failed', failure: failed } }),
    'common.retry',
  ],
  ['a change that failed', '/', signedIn({ failure: { kind: 'network' } }), 'error.network'],
  ['unknown address', '/nowhere/at/all', signedIn(), 'notFound.title'],
];

async function render(path: string, state: State, locale: 'tr' | 'en'): Promise<string> {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  const store = createStore(controlledApi().api, { initial: state });
  return renderToString(
    <App store={store} router={router} initialLocale={locale} storage={null} />,
  );
}

/** As `renderToString` writes it. */
const escaped = (text: string) => renderToString(<>{text}</>);

describe.each(LOCALES)('the screens in %s', (locale) => {
  const { t } = createTranslator(locale);

  it.each(SCREENS)('render: %s', async (_, path, state, key) => {
    const html = await render(path, state, locale);
    expect(html).toContain(escaped(t(key)));
    // No placeholder left over, and no key shown in place of its text.
    expect(html.replaceAll(/<[^>]*>/g, ' ')).not.toMatch(/\{\w+\}/);
    for (const other of Object.keys(CATALOGUES[locale])) expect(html).not.toContain(`>${other}<`);
    // One first heading on every screen but the splash.
    expect(html.match(/<h1[ >]/g)?.length ?? 0).toBe(state.session.kind === 'loading' ? 0 : 1);
  });

  it.each(['missing', 'invalid'] as const)('render the configuration error: %s', (reason) => {
    const html = renderToString(<ConfigError reason={reason} locale={locale} />);
    expect(html).toContain(escaped(t(`config.${reason}`)));
    expect(html.match(/<h1[ >]/g)).toHaveLength(1);
  });
});

describe('the shell', () => {
  it('has its landmarks, a skip link and one entry per screen that exists', async () => {
    const html = await render('/', signedIn(), 'tr');
    expect(html).toContain('class="skip-link" href="#content"');
    for (const landmark of ['<header', '<nav', '<main id="content"']) {
      expect(html).toContain(landmark);
    }
    expect(html.match(/<li>/g)).toHaveLength(1);
  });

  it('offers the switch only where there is something to switch to', async () => {
    expect(await render('/', signedIn(), 'en')).toContain('workspace-switch');
    expect(await render('/', signedIn({}, FIRST, 1), 'en')).not.toContain('workspace-switch');
  });

  it('labels the fields of the sign-in for a password manager', async () => {
    const html = await render('/sign-in', anonymous('none'), 'en');
    expect(html).toMatch(/<label for="email">/);
    expect(html).toMatch(/autoComplete="username"/i);
    expect(html).toMatch(/autoComplete="current-password"/i);
  });
});
