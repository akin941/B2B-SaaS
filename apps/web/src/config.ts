/**
 * What differs between installations, read from `/config.json` before anything is rendered, so
 * that one build serves every installation.
 */
import { z } from 'zod';

/**
 * A path on the origin of the page: the session cookie goes nowhere else and there is no CORS, so
 * an address of another origin could never work.
 */
const sameOriginPath = z.string().regex(/^(\/[A-Za-z0-9._~-]+)+$/);

export const RuntimeConfig = z.strictObject({
  apiBaseUrl: sameOriginPath,
  defaultLocale: z.enum(['tr', 'en']),
});
export type RuntimeConfig = z.infer<typeof RuntimeConfig>;

export const CONFIG_PATH = '/config.json';

export type ConfigResult =
  | { readonly ok: true; readonly config: RuntimeConfig }
  /** `missing`: the file could not be read; `invalid`: it was read and is not a configuration. */
  | { readonly ok: false; readonly reason: 'missing' | 'invalid' };

export async function loadConfig(fetcher: typeof fetch): Promise<ConfigResult> {
  let text: string;
  try {
    const response = await fetcher(CONFIG_PATH, { cache: 'no-store' });
    if (!response.ok) return { ok: false, reason: 'missing' };
    text = await response.text();
  } catch {
    return { ok: false, reason: 'missing' };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  const parsed = RuntimeConfig.safeParse(value);
  return parsed.success ? { ok: true, config: parsed.data } : { ok: false, reason: 'invalid' };
}
