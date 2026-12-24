/**
 * The browser suite, run by `pnpm test:browser` (scripts/dev/browser-tests.ts), which starts the API
 * and the built app. The browser is the installed one that AIBOS_BROWSER_PATH names.
 *
 * The logs of the public repository are public: no trace, no video, and the only screenshot is the
 * one of a failure that e2e/support.ts takes with the password fields emptied. A password stays
 * out of logs by more than that: the app does not write it into the markup (src/ui/sign-in.tsx),
 * the tests type it instead of filling it in, and assert nothing on the field while it holds one.
 */
import { defineConfig } from '@playwright/test';

// No snapshot of the page at a failure: it is taken from the accessibility tree, which holds the
// text of a password field whatever the markup says. The snapshot that a failed assertion carries
// with its error is removed by the fixture of e2e/support.ts.
process.env['PLAYWRIGHT_NO_COPY_PROMPT'] = '1';

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  // Not under dist/, which is what the web server serves and what a build caches.
  outputDir: './browser-results',
  // One server with limits per person and per address: the tests run one after another.
  workers: 1,
  forbidOnly: true,
  retries: 0,
  // The second turns a run red in which a test did not run.
  reporter: [['list'], ['./e2e/all-ran.ts']],
  use: {
    baseURL: process.env['AIBOS_WEB_URL'] ?? 'http://127.0.0.1:4173',
    launchOptions: { executablePath: process.env['AIBOS_BROWSER_PATH'] ?? '' },
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
});
