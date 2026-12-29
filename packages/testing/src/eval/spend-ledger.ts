/**
 * What model calls have cost: one JSON line per call, in integer micro-dollars. A ledger that
 * cannot be read in full is an error, never a smaller total.
 */
import { readFileSync } from 'node:fs';
import { appendFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isObject } from './json.ts';
import { PRICE_TABLE } from './prices.ts';

/** Owner decision of 2026-12-22 (RUNTIME_POC_BUDGET): the whole proof of concept. */
export const POC_LIMIT_USD = '60';
/** Owner decision D-111: all product API spend in one calendar month. */
export const MONTHLY_LIMIT_USD = '150';

/** `"4.1"` as micro-dollars, read digit by digit: a float would be off by one at some amounts. */
function microUsdOf(amount: string): bigint {
  const parts = typeof amount === 'string' ? /^(\d+)(?:\.(\d{1,6}))?$/.exec(amount) : null;
  if (parts === null) {
    throw new Error('An amount is a decimal string of USD with at most six decimals, like "4.1"');
  }
  return BigInt(`${parts[1] ?? ''}${(parts[2] ?? '').padEnd(6, '0')}`);
}

export const DEFAULT_SPEND_DIRECTORY = resolve(import.meta.dirname, '../../../../.spend');
const FILE = 'ledger.jsonl';

export interface SpendUsage {
  readonly runId: string;
  readonly arm: string;
  readonly model: string;
  /** Input tokens that were not read from a cache. */
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Input tokens read from a cache, not counted in `inputTokens`. */
  readonly cachedInputTokens: number;
}

export interface SpendEntry extends SpendUsage {
  /** ISO 8601, UTC. */
  readonly at: string;
  readonly microUsd: number;
  readonly priceVersion: string;
}

const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** The entry of one call. Throws for a model without a price. */
export function priceSpend(usage: SpendUsage, at: Date): SpendEntry {
  const { runId, arm, model, inputTokens, outputTokens, cachedInputTokens } = usage;
  if (!Object.hasOwn(PRICE_TABLE.models, model)) throw new Error(`No price for model ${model}`);
  const price = PRICE_TABLE.models[model as keyof typeof PRICE_TABLE.models];
  if (![inputTokens, outputTokens, cachedInputTokens].every(count)) {
    throw new Error('Token counts are non-negative integers');
  }
  if (typeof runId !== 'string' || runId === '' || typeof arm !== 'string' || arm === '') {
    throw new Error('A spend entry names its run and its arm');
  }
  const picoUsd =
    BigInt(inputTokens) * BigInt(price.input) +
    BigInt(outputTokens) * BigInt(price.output) +
    BigInt(cachedInputTokens) * BigInt(price.cachedInput);
  return {
    at: at.toISOString(),
    runId,
    arm,
    model,
    inputTokens,
    outputTokens,
    cachedInputTokens,
    // Rounded up: a call that cost something is never recorded as free.
    microUsd: Number((picoUsd + 999_999n) / 1_000_000n),
    priceVersion: PRICE_TABLE.version,
  };
}

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function parseLine(line: string): SpendEntry | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObject(value)) return null;
  const text = ['at', 'runId', 'arm', 'model', 'priceVersion'].every(
    (key) => typeof value[key] === 'string' && value[key] !== '',
  );
  const numbers = ['inputTokens', 'outputTokens', 'cachedInputTokens', 'microUsd'].every((key) =>
    count(value[key]),
  );
  return text && numbers && INSTANT.test(value['at'] as string)
    ? (value as unknown as SpendEntry)
    : null;
}

export class SpendLedger {
  readonly path: string;
  readonly #directory: string;
  readonly #now: () => Date;

  constructor(options: { directory?: string; now?: () => Date } = {}) {
    this.#directory = options.directory ?? DEFAULT_SPEND_DIRECTORY;
    this.#now = options.now ?? (() => new Date());
    this.path = join(this.#directory, FILE);
  }

  async record(usage: SpendUsage): Promise<SpendEntry> {
    const entry = priceSpend(usage, this.#now());
    await mkdir(this.#directory, { recursive: true });
    // One write to a file opened for appending: lines of concurrent writers do not mix.
    await appendFile(this.path, `${JSON.stringify(entry)}\n`, { flag: 'a' });
    return entry;
  }

  /** All entries. No file yet means no spend; anything else that is not a whole ledger throws. */
  entries(): readonly SpendEntry[] {
    let text: string;
    try {
      text = readFileSync(this.path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new Error(`The spend ledger cannot be read: ${this.path}`, { cause: error });
    }
    if (!text.endsWith('\n')) {
      throw new Error(`The spend ledger is damaged (empty or cut off): ${this.path}`);
    }
    return text
      .slice(0, -1)
      .split('\n')
      .map((line, index) => {
        const entry = parseLine(line);
        if (entry === null) {
          throw new Error(`The spend ledger is damaged: ${this.path} line ${String(index + 1)}`);
        }
        return entry;
      });
  }

  #total(of: (entry: SpendEntry) => boolean): number {
    return this.entries()
      .filter(of)
      .reduce((sum, entry) => sum + entry.microUsd, 0);
  }

  /** In micro-dollars, as are the other totals. */
  runTotal(runId: string): number {
    return this.#total((entry) => entry.runId === runId);
  }

  /** A calendar month in UTC, `YYYY-MM`. */
  monthTotal(month: string): number {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('A month is written YYYY-MM');
    return this.#total((entry) => entry.at.startsWith(`${month}-`));
  }

  /** Everything in the ledger. */
  pocTotal(): number {
    return this.#total(() => true);
  }

  /**
   * Throws unless `plannedUsd` still fits: the whole ledger under `limitUsd`, and this month under
   * the monthly limit, whatever `limitUsd` says. A live run calls this before it starts.
   */
  assertBudget({ limitUsd, plannedUsd }: { limitUsd: string; plannedUsd: string }): void {
    const planned = microUsdOf(plannedUsd);
    const check = (name: string, spent: number, limit: string) => {
      if (BigInt(spent) + planned > microUsdOf(limit)) {
        throw new Error(
          `Budget exceeded (${name}): ${String(spent)} + ${String(planned)} micro-USD is over ` +
            `${limit} USD`,
        );
      }
    };
    check('limit', this.pocTotal(), limitUsd);
    check('month', this.monthTotal(this.#now().toISOString().slice(0, 7)), MONTHLY_LIMIT_USD);
  }
}
