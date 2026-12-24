/**
 * Shown where /config.json cannot be used. The installation's language is unknown then, so the
 * text is in the person's chosen language first and in the other one below.
 */
import { createTranslator, LOCALES, type Locale } from '../i18n/index.ts';
import { BrandMark, Notice } from './parts.tsx';

export function ConfigError({
  reason,
  locale,
}: {
  readonly reason: 'missing' | 'invalid';
  readonly locale: Locale;
}) {
  const [first, second] = [locale, ...LOCALES.filter((other) => other !== locale)].map(
    createTranslator,
  );
  if (!first || !second) return null;
  return (
    <div className="standalone">
      <header className="standalone-bar">
        <span className="brand">
          <BrandMark />
          <span className="brand-name">{first.t('app.name')}</span>
        </span>
      </header>
      <main id="content" className="standalone-main">
        <div className="card standalone-card">
          <h1>{first.t('config.title')}</h1>
          <Notice kind="error" role="alert">
            <p>{first.t(`config.${reason}`)}</p>
          </Notice>
          <div className="other-language" lang={second.locale}>
            <p className="notice-title">{second.t('config.title')}</p>
            <p>{second.t(`config.${reason}`)}</p>
          </div>
          <button
            type="button"
            className="button button-primary"
            onClick={() => {
              location.reload();
            }}
          >
            {first.t('common.retry')}
          </button>
        </div>
      </main>
    </div>
  );
}
