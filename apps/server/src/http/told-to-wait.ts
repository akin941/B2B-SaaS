/**
 * The log of answers that only say "later": busy, or over a limit. Whoever is told so may ask again
 * at once and as often as they like, so a client has one line in a minute, and then the number of
 * the rest. In memory and bounded.
 */
const WINDOW_MS = 60_000;
const MAX_CLIENTS = 10_000;

/** What the number is written with: the request that had the line. */
export interface First {
  readonly requestId: string;
  readonly route: string | undefined;
}

export class ToldToWait {
  readonly #maxClients: number;
  readonly #open = new Map<string, First & { readonly until: number; more: number }>();

  constructor(maxClients = MAX_CLIENTS) {
    this.#maxClients = maxClients;
  }

  /** Whether this one has the line of its client; otherwise it is counted. */
  isFirst(client: string, request: First): boolean {
    const known = this.#open.get(client);
    if (known && known.until > Date.now()) {
      known.more += 1;
      return false;
    }
    // In the order they begin, which is the order they end.
    this.#open.delete(client);
    this.#open.set(client, { ...request, until: Date.now() + WINDOW_MS, more: 0 });
    return true;
  }

  /** The windows that are over, or all of them, each once; those without a further answer not. */
  over(all = false): (First & { readonly count: number })[] {
    const now = Date.now();
    const found: (First & { readonly count: number })[] = [];
    for (const [client, { requestId, route, until, more }] of this.#open) {
      if (!all && until > now && this.#open.size <= this.#maxClients) break;
      this.#open.delete(client);
      if (more > 0) found.push({ requestId, route, count: more });
    }
    return found;
  }
}
