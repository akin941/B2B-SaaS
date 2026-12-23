/**
 * Says at the very end of a run that it took only a part of the mutation cases, so that its log
 * cannot be mistaken for that of a full run. Registered by path in vitest.leak.config.ts.
 */
const PART = /^mutation shard (\d+)\/(\d+): (\d+) of (\d+) cases/;

export default class PartialReporter {
  #notice: string | undefined;

  onUserConsoleLog({ content }: { content: string }): void {
    const [, index, of, taken, total] = PART.exec(content) ?? [];
    if (total !== undefined) {
      this.#notice = `PARTIAL: mutation shard ${String(index)} of ${String(of)}, ${String(taken)} of ${total} cases`;
    }
  }

  onTestRunEnd(): void {
    if (this.#notice !== undefined) console.log(`\n${this.#notice}`);
  }
}
