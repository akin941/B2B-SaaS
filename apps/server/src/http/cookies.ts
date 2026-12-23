/** What a handler may do about cookies: say which the server sends once its answer has passed. */
import type { CookieRecorder } from '@aibos/registry';

/** A name, a value and attributes on one line; anything else would not be one header. */
const SET_COOKIE = /^[\w!#$%&'*+.^`|~-]+=[ -~]*$/;
const ENDED = /;\s*max-age=0\s*(;|$)/i;

export interface RecordedCookies {
  readonly recorder: CookieRecorder;
  values(): string[];
  /**
   * Undoes what the cookies were for, because nobody gets them. Each is undone once, however often
   * this is called; what a later `set` notes is for the next call.
   */
  takeBack(): Promise<void>;
}

export function recordCookies(): RecordedCookies {
  const noted: string[] = [];
  let undo: (() => Promise<void>)[] = [];
  const note = (values: readonly string[], fits: (value: string) => boolean) => {
    // The value of a cookie opens a session: it is in no message.
    if (!values.every((value) => SET_COOKIE.test(value) && fits(value))) {
      throw new TypeError('Not a Set-Cookie value of the authentication port');
    }
    noted.push(...values);
  };
  return {
    recorder: Object.freeze<CookieRecorder>({
      set: (values, unsent) => {
        // First: a value that is refused below is as good as one that was not sent.
        undo.push(unsent);
        note(values, () => true);
      },
      clear: (values) => {
        note(values, (value) => ENDED.test(value));
      },
    }),
    values: () => [...noted],
    takeBack: async () => {
      const all = undo;
      undo = [];
      await Promise.all(all.map((each) => each()));
    },
  };
}
