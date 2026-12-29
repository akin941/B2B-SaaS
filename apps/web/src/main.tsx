/** Reads the configuration, then starts the application: nothing is rendered before it is known. */
// First: it has to run before any module builds a schema.
import './zod-without-eval.ts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createApiClient } from './api/client.ts';
import { createApi } from './api/endpoints.ts';
import { App } from './app.tsx';
import { loadConfig } from './config.ts';
import { chosenLocale, createTranslator } from './i18n/index.ts';
import { createAppRouter } from './routes/router.tsx';
import { createStore } from './state/store.ts';
import './styles/tokens.css';
import './styles/app.css';
import { ConfigError } from './ui/config-error.tsx';

/** The browser may refuse the property itself where storage is switched off. */
function localStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

async function start(element: HTMLElement): Promise<void> {
  const view = createRoot(element);
  const storage = localStore();
  const loading = createTranslator(chosenLocale(storage, 'tr'));
  view.render(<main className="splash">{loading.t('common.loading')}</main>);

  const result = await loadConfig((input, init) => fetch(input, init));
  if (!result.ok) {
    const locale = chosenLocale(storage, 'tr');
    document.documentElement.lang = locale;
    document.title = createTranslator(locale).t('config.title');
    view.render(<ConfigError reason={result.reason} locale={locale} />);
    return;
  }

  // Tells the other tabs that the session changed. The message carries nothing.
  const tabs = new BroadcastChannel('aibos.session');
  const send = createApiClient({
    baseUrl: result.config.apiBaseUrl,
    fetch: (input, init) => fetch(input, init),
  });
  const store = createStore(createApi(send), {
    changed: () => {
      tabs.postMessage('changed');
    },
  });
  tabs.addEventListener('message', () => void store.revalidate());
  void store.load();

  view.render(
    <StrictMode>
      <App
        store={store}
        router={createAppRouter()}
        initialLocale={chosenLocale(storage, result.config.defaultLocale)}
        storage={storage}
      />
    </StrictMode>,
  );
}

const element = document.getElementById('app');
if (element) void start(element);
