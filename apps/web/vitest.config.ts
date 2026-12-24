import { defineConfig } from 'vitest/config';

// Unit tests run in Node, without a DOM; what needs a browser is in e2e/ and runs in Playwright.
export default defineConfig({
  test: { include: ['test/**/*.test.{ts,tsx}'], environment: 'node' },
});
