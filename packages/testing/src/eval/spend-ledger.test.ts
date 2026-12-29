import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRICE_TABLE } from './prices.js';
import {
  DEFAULT_SPEND_DIRECTORY,
  MONTHLY_LIMIT_USD,
  POC_LIMIT_USD,
  priceSpend,
  SpendLedger,
  type SpendUsage,
} from './spend-ledger.js';

let root: string;
let count = 0;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'spend-ledger-'));
});
afterAll(async () => {
  // Exactly the directory made above.
  await rm(root, { recursive: true, force: true });
});

const directory = () => join(root, String(++count));
const at = (instant: string) => () => new Date(instant);

const usage = (more: Partial<SpendUsage> = {}): SpendUsage => ({
  runId: 'run-1',
  arm: 'D1',
  model: 'claude-haiku-5-5',
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  ...more,
});

/** Sonnet output is 10 USD per million tokens. */
const dollars = (amount: number) =>
  usage({ model: 'claude-sonnet-5-6', outputTokens: amount * 100_000 });

describe('prices', () => {
  const cost = (more: Partial<SpendUsage>) => priceSpend(usage(more), new Date(0)).microUsd;

  it('are the list prices of the budget document, in whole micro-dollars', () => {
    const million = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
    expect(cost(million)).toBe(600_000);
    expect(cost({ ...million, model: 'claude-sonnet-5-6' })).toBe(12_000_000);
    expect(cost({ cachedInputTokens: 1_000_000 })).toBe(100_000);
    expect(cost({ ...million, model: 'fake' })).toBe(0);
    expect(cost({ inputTokens: 1 })).toBe(1);
    expect(PRICE_TABLE).toMatchObject({
      source: 'docs/research/RUNTIME_POC_BUDGET.md',
      date: '2026-12-22',
    });
  });

  it.each(['claude-opus-5', 'toString', ''])('has none for "%s": an error', (model) => {
    expect(() => cost({ model })).toThrow('No price for model');
  });

  it('refuses counts that are no counts', () => {
    for (const inputTokens of [-1, 0.5, Number.NaN, Infinity]) {
      expect(() => cost({ inputTokens })).toThrow('non-negative integers');
    }
    expect(() => cost({ runId: '' })).toThrow('names its run');
  });
});

describe('the totals', () => {
  it('are per run and per month, across a month boundary', async () => {
    const dir = directory();
    const december = new SpendLedger({ directory: dir, now: at('2026-12-31T23:59:59.999Z') });
    const january = new SpendLedger({ directory: dir, now: at('2027-01-01T00:00:00.000Z') });
    await december.record(dollars(1));
    await january.record(dollars(2));
    await january.record({ ...dollars(4), runId: 'run-2' });
    expect(january.runTotal('run-1')).toBe(3_000_000);
    expect(january.runTotal('run-2')).toBe(4_000_000);
    expect(january.monthTotal('2026-12')).toBe(1_000_000);
    expect(january.monthTotal('2027-01')).toBe(6_000_000);
    expect(january.pocTotal()).toBe(7_000_000);
    expect(() => january.monthTotal('202701')).toThrow('YYYY-MM');
    expect(readFileSync(january.path, 'utf8').split('\n')).toHaveLength(4);
  });

  it('is zero before the first entry', () => {
    expect(new SpendLedger({ directory: directory() }).pocTotal()).toBe(0);
  });

  it('keeps every line of twenty writers at once', async () => {
    const dir = directory();
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        new SpendLedger({ directory: dir }).record({ ...dollars(1), runId: `run-${String(i)}` }),
      ),
    );
    const ledger = new SpendLedger({ directory: dir });
    expect(ledger.entries()).toHaveLength(20);
    expect(new Set(ledger.entries().map((e) => e.runId)).size).toBe(20);
    expect(ledger.pocTotal()).toBe(20_000_000);
  });
});

describe('assertBudget', () => {
  const now = at('2026-12-23T12:00:00.000Z');
  const budget = (ledger: SpendLedger, limitUsd: string, plannedUsd: string) => () => {
    ledger.assertBudget({ limitUsd, plannedUsd });
  };

  it('allows what still fits under the limit of the proof of concept, and no more', async () => {
    expect([POC_LIMIT_USD, MONTHLY_LIMIT_USD]).toEqual(['60', '150']);
    const ledger = new SpendLedger({ directory: directory(), now });
    await ledger.record(dollars(59));
    expect(budget(ledger, POC_LIMIT_USD, '1')).not.toThrow();
    expect(budget(ledger, POC_LIMIT_USD, '1.000001')).toThrow('Budget exceeded (limit)');
    await ledger.record(dollars(1));
    expect(budget(ledger, POC_LIMIT_USD, '0')).not.toThrow();
    expect(budget(ledger, POC_LIMIT_USD, '0.000001')).toThrow('Budget exceeded (limit)');
  });

  // Amounts whose product with 1e6 is not a whole number as a float.
  it.each(['4.1', '8.2', '16.4', '0.000249'])('is exact at a limit of %s USD', (amount) => {
    const ledger = new SpendLedger({ directory: directory(), now });
    expect(budget(ledger, amount, amount)).not.toThrow();
    const over = (Number(amount) + 0.000001).toFixed(6);
    expect(budget(ledger, amount, over)).toThrow('Budget exceeded (limit)');
  });

  it('holds the month under 150 USD whatever limit is asked for', async () => {
    const dir = directory();
    await new SpendLedger({ directory: dir, now: at('2026-11-30T00:00:00.000Z') }).record(
      dollars(100),
    );
    const ledger = new SpendLedger({ directory: dir, now });
    await ledger.record(dollars(149));
    expect(budget(ledger, '1000', '1')).not.toThrow();
    expect(budget(ledger, '1000', '1.000001')).toThrow('Budget exceeded (month)');
  });

  it('refuses what is not a plain decimal amount', () => {
    const ledger = new SpendLedger({ directory: directory(), now });
    for (const bad of ['', 'NaN', '-1', 'Infinity', '1e3', '0.0000001', '1,5', ' 1', 60]) {
      expect(budget(ledger, '60', bad as string)).toThrow('decimal string');
      expect(budget(ledger, bad as string, '0')).toThrow('decimal string');
    }
  });
});

describe('a ledger that cannot be read in full is an error, never "0 spent"', () => {
  const line = JSON.stringify(priceSpend(dollars(1), new Date(0)));

  it.each([
    ['a damaged line', `${line}\nnot json\n`, 'damaged'],
    ['a line with a field missing', `${line}\n{"runId":"run-1"}\n`, 'line 2'],
    ['a negative amount', `${line.replace('"microUsd":', '"microUsd":-')}\n`, 'line 1'],
    ['a time that is no time', `${line.replace('1970-01-01T', 'then ')}\n`, 'line 1'],
    ['a cut-off last line', `${line}\n${line.slice(0, 20)}`, 'cut off'],
    ['a blank line', `${line}\n\n`, 'line 2'],
    ['an empty file', '', 'empty'],
  ])('%s', (_title, content, message) => {
    const dir = directory();
    mkdirSync(dir);
    const ledger = new SpendLedger({ directory: dir });
    writeFileSync(ledger.path, content);
    for (const read of [
      () => ledger.pocTotal(),
      () => ledger.runTotal('run-1'),
      () => ledger.monthTotal('1970-01'),
      () => {
        ledger.assertBudget({ limitUsd: '60', plannedUsd: '0' });
      },
    ]) {
      expect(read).toThrow(message);
    }
  });

  it('a file that cannot be read', () => {
    const ledger = new SpendLedger({ directory: directory() });
    mkdirSync(ledger.path, { recursive: true });
    expect(() => ledger.pocTotal()).toThrow('cannot be read');
  });
});

it('writes to .spend/ at the repository root, which git ignores', () => {
  const repository = resolve(import.meta.dirname, '../../../..');
  expect(DEFAULT_SPEND_DIRECTORY).toBe(join(repository, '.spend'));
  expect(readFileSync(join(repository, 'package.json'), 'utf8')).toContain('"ai-business-os"');
  expect(readFileSync(join(repository, '.gitignore'), 'utf8').split('\n')).toContain('.spend/');
});
