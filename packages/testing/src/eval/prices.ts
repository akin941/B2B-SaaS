/**
 * List prices in micro-dollars per million tokens, copied from
 * docs/research/RUNTIME_POC_BUDGET.md (prices as of 2026-12-22). A change is a new version.
 * That document names no price for cached input, so cached tokens cost the full input price:
 * too much rather than too little.
 */
export const PRICE_TABLE = Object.freeze({
  version: '2026-12-22',
  source: 'docs/research/RUNTIME_POC_BUDGET.md',
  date: '2026-12-22',
  models: Object.freeze({
    'claude-haiku-5-5': { input: 100_000, output: 500_000, cachedInput: 100_000 },
    'claude-sonnet-5-6': { input: 2_000_000, output: 10_000_000, cachedInput: 2_000_000 },
    /** The fake model costs nothing. */
    fake: { input: 0, output: 0, cachedInput: 0 },
  }),
});
