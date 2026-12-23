/**
 * What the server writes about a failure: names, codes and places, never a message or a value,
 * which can quote what a caller sent or what a row holds.
 */
export type LogEntry = Readonly<Record<string, unknown>> & { readonly event: string };
export type Log = (entry: LogEntry) => void;

export const stderrLog: Log = (entry) => {
  process.stderr.write(`${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`);
};

const LOG_FAILED = '{"event":"log-failed"}\n';

/** A log that never fails who calls it: whatever a logger does, a request goes on. */
export function safely(log: Log): Log {
  const lastResort = () => {
    try {
      process.stderr.write(LOG_FAILED);
    } catch {
      // Nowhere left to say it.
    }
  };
  // It says `void`, and may still hand back a promise.
  const heard: (entry: LogEntry) => unknown = log;
  return (entry) => {
    try {
      // A logger that turns out to be asynchronous must not reject unheard: that ends the process.
      const result = heard(entry);
      if (result instanceof Promise) result.catch(lastResort);
    } catch {
      lastResort();
    }
  };
}

/** File, line and column of the stack, after the message: a message can look like a stack line. */
function frames(error: Error): string[] {
  const { message, stack } = error;
  const start = typeof stack === 'string' ? stack.indexOf(message) : -1;
  if (stack === undefined || start < 0) return [];
  return stack
    .slice(start + message.length)
    .split('\n')
    .flatMap(
      (line) => /^\s+at (?:.*\()?((?:file:\/\/|node:|\/).*:\d+:\d+)\)?$/.exec(line)?.[1] ?? [],
    )
    .slice(0, 8);
}

const plain = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(value) ? value : undefined;

export function errorFields(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { error: typeof error };
  const { code } = error as { code?: unknown };
  return { error: plain(error.name), code: plain(code), at: frames(error) };
}
