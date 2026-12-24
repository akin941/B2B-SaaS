/**
 * The browser suite, run by `pnpm test:browser` (scripts/dev/browser-tests.ts), which starts the API
 * and the built app. The browser is the installed one that AIBOS_BROWSER_PATH names.
 *
 * The logs of the public repository are public: no trace, no video, and the only screenshot is the
 * one of a failure that e2e/support.ts takes with the password fields emptied.
 */
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  outputDir: './dist/browser-results',
  // One server with limits per person and per address: the tests run one after another.
  workers: 1,
  forbidOnly: true,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: process.env['AIBOS_WEB_URL'] ?? 'http://127.0.0.1:4173',
    launchOptions: { executablePath: process.env['AIBOS_BROWSER_PATH'] ?? '' },
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
});
