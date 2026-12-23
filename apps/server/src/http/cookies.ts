/** What a handler may do about cookies: say which the server sends once its answer has passed. */
import type { CookieRecorder } from '@aibos/registry';

/** A name, a value and attributes on one line; anything else would not be one header. */
const SET_COOKIE = /^[\w!#$%&'*+.^`|~-]+=[ -~]*$/;
const ENDED = /;\s*max-age=0\s*(;|$)/i;

export function recordCookies(): { readonly recorder: CookieRecorder; values(): string[] } {
  const noted: string[] = [];
  const note = (values: readonly string[], fits: (value: string) => boolean) => {
    // The value of a cookie opens a session: it is in no message.
    if (!values.every((value) => SET_COOKIE.test(value) && fits(value))) {
      throw new TypeError('Not a Set-Cookie value of the authentication port');
    }
    noted.push(...values);
  };
  return {
    recorder: Object.freeze<CookieRecorder>({
      set: (values) => {
        note(values, () => true);
      },
      clear: (values) => {
        note(values, (value) => ENDED.test(value));
      },
    }),
    values: () => [...noted],
  };
}
