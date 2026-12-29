import { useEffect, useRef, useState, type MouseEvent, type SyntheticEvent } from 'react';
import { useAnnounce, useApp, useSlow, useStoreState } from './context.tsx';
import { Heading, Notice, Standalone } from './parts.tsx';

type Missing = { readonly email: boolean; readonly password: boolean };
const NOTHING: Missing = { email: false, password: false };

/** A link of the error summary: the focus moves to its field, and no history entry is left. */
function showField(event: MouseEvent<HTMLAnchorElement>): void {
  // With a modifier key it stays a link, to be opened elsewhere.
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  document.getElementById(event.currentTarget.hash.slice(1))?.focus();
}

export function SignInScreen() {
  const { store, translator } = useApp();
  const { t } = translator;
  const { session, pending, failure } = useStoreState();
  const [email, setEmail] = useState('');
  // Read from the field when it is sent, and never given to React: React copies the value of a
  // field it controls into the `value` attribute, where every tool that reads the page finds it.
  const passwordField = useRef<HTMLInputElement>(null);
  const [visible, setVisible] = useState(false);
  const [missing, setMissing] = useState<Missing>(NOTHING);
  /** Counts the refusals, so that the same one a second time takes the focus again. */
  const [refusals, setRefusals] = useState(0);
  const summary = useRef<HTMLDivElement>(null);
  const sending = pending === 'sign-in';
  const slow = useSlow(sending);

  const expired = session.kind === 'anonymous' && session.why === 'expired';
  useAnnounce(
    sending
      ? [t('signIn.submitting'), ...(slow ? [t('common.slow')] : [])].join(' ')
      : expired
        ? t('signIn.expired')
        : null,
  );

  useEffect(() => {
    store.clearFailure();
  }, [store]);
  useEffect(() => {
    if (refusals > 0) summary.current?.focus();
  }, [refusals]);

  const submit = async (event: SyntheticEvent) => {
    event.preventDefault();
    if (sending) return;
    const field = passwordField.current;
    const password = field?.value ?? '';
    const empty = { email: email.trim() === '', password: password === '' };
    setMissing(empty);
    if (empty.email || empty.password) {
      store.clearFailure();
      setRefusals((count) => count + 1);
      return;
    }
    if (await store.signIn(email.trim(), password)) return;
    if (field) field.value = '';
    setVisible(false);
    setRefusals((count) => count + 1);
  };

  // One answer for every refused sign-in: it says nothing about who has an account.
  const refused =
    failure?.kind === 'server' &&
    (failure.code === 'UNAUTHENTICATED' || failure.code === 'VALIDATION_FAILED');
  const incomplete = missing.email || missing.password;

  return (
    <Standalone>
      <Heading>{t('signIn.title')}</Heading>
      <p className="lead">{t('signIn.intro')}</p>
      {expired && !failure && !incomplete ? (
        <Notice kind="info">
          <p>{t('signIn.expired')}</p>
        </Notice>
      ) : null}
      {incomplete || failure ? (
        <Notice
          kind="error"
          ref={summary}
          {...(incomplete || refused ? { title: t('signIn.failedTitle') } : {})}
        >
          {incomplete ? (
            <ul>
              {missing.email ? (
                <li>
                  <a href="#email" onClick={showField}>
                    {t('signIn.emailMissing')}
                  </a>
                </li>
              ) : null}
              {missing.password ? (
                <li>
                  <a href="#password" onClick={showField}>
                    {t('signIn.passwordMissing')}
                  </a>
                </li>
              ) : null}
            </ul>
          ) : failure ? (
            <p>{refused ? t('signIn.failed') : translator.failure(failure)}</p>
          ) : null}
        </Notice>
      ) : null}
      <form noValidate onSubmit={(event) => void submit(event)}>
        <div className="field">
          <label htmlFor="email">{t('signIn.email')}</label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            readOnly={sending}
            aria-invalid={missing.email || undefined}
            aria-describedby={missing.email ? 'email-error' : undefined}
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
            }}
          />
          {missing.email ? (
            <p className="field-error" id="email-error">
              {t('signIn.emailMissing')}
            </p>
          ) : null}
        </div>
        <div className="field">
          <label htmlFor="password">{t('signIn.password')}</label>
          <div className="password">
            <input
              id="password"
              name="password"
              type={visible ? 'text' : 'password'}
              autoComplete="current-password"
              autoCapitalize="none"
              spellCheck={false}
              required
              readOnly={sending}
              aria-invalid={missing.password || undefined}
              aria-describedby={missing.password ? 'password-error' : undefined}
              ref={passwordField}
            />
            <button
              type="button"
              className="reveal"
              aria-label={visible ? t('signIn.hidePasswordLabel') : t('signIn.showPasswordLabel')}
              aria-controls="password"
              onClick={() => {
                setVisible((shown) => !shown);
              }}
            >
              {visible ? t('signIn.hidePassword') : t('signIn.showPassword')}
            </button>
          </div>
          {missing.password ? (
            <p className="field-error" id="password-error">
              {t('signIn.passwordMissing')}
            </p>
          ) : null}
        </div>
        {/* Not `disabled`: that would throw the focus away. `submit` ignores a second press. */}
        <button
          type="submit"
          className="button button-primary button-wide"
          aria-disabled={sending || undefined}
          aria-busy={sending || undefined}
        >
          {sending ? t('signIn.submitting') : t('signIn.submit')}
        </button>
        {slow ? <p className="slow">{t('common.slow')}</p> : null}
      </form>
      <p className="help">{t('signIn.help')}</p>
    </Standalone>
  );
}
