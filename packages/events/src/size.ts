/**
 * How long the data of a job is as the text the database makes of it, which is how the worker reads
 * it. The policy `publish_as_queue` measures the same and has the same limit; test/size.db.test.ts
 * holds the two together.
 */

/** In bytes: a hundred times what ids and codes need, and nothing to read or to write. */
export const MAX_JOB_BYTES = 16_384;

/** Of a JSON text: a string, what stands between two values, or a number. */
const TOKEN = /"(?:[^"\\]|\\.)*"|[,:]|-?\d+(?:\.(?<fraction>\d+))?(?:e(?<exponent>[+-]\d+))?/g;

/**
 * Of what `JSON.stringify` has written. `jsonb` puts a blank behind each comma and colon, and writes
 * a number out: `1e+308` has 309 digits. Strings are the same in both.
 */
export function databaseBytes(json: string): number {
  let bytes = Buffer.byteLength(json);
  for (const { 0: token, groups } of json.matchAll(TOKEN)) {
    if (token === ',' || token === ':') bytes += 1;
    else if (groups?.['exponent'] !== undefined) {
      const exponent = Number(groups['exponent']);
      const fraction = groups['fraction']?.length ?? 0;
      const sign = token.startsWith('-') ? 1 : 0;
      // JavaScript writes an exponent only from 21 on, past the last digit, and below -6.
      const digits = exponent > 0 ? exponent + 1 : 2 - exponent + fraction;
      bytes += sign + digits - token.length;
    }
  }
  return bytes;
}

/** The database makes it longer, never shorter: one that is too long already is not looked through. */
export const fitsInJob = (json: string): boolean =>
  json.length <= MAX_JOB_BYTES && databaseBytes(json) <= MAX_JOB_BYTES;
