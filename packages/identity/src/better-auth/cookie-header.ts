/**
 * The session cookie of a `Cookie` header, found by its exact name. The library's own parser is
 * never given what a client sent: it removes every blank that `trim` knows from a name, and a
 * browser keeps U+00A0 in one. A page of a sister site can therefore set a cookie that is not
 * `__Host-session` for the browser, and would be for the library.
 */

/** What a value may consist of (RFC 6265, cookie-octet). */
const VALUE = /^[!#-+\--:<-[\]-~]+$/;

/** Without the spaces and tabs around it, which belong to the header; any other blank is a letter. */
function piece(text: string, from: number, to: number): string {
  const isBlank = (at: number) => text[at] === ' ' || text[at] === '\t';
  while (from < to && isBlank(from)) from += 1;
  while (to > from && isBlank(to - 1)) to -= 1;
  return text.slice(from, to);
}

/** Every cookie of exactly this name, as `name=value`; `undefined` for one with no such value. */
export function cookiesNamed(header: string, name: string): (string | undefined)[] {
  const found: (string | undefined)[] = [];
  for (let from = 0; from <= header.length;) {
    const semicolon = header.indexOf(';', from);
    const end = semicolon === -1 ? header.length : semicolon;
    const cookie = piece(header, from, end);
    if (cookie === name) found.push(undefined);
    else if (cookie.startsWith(`${name}=`)) {
      found.push(VALUE.test(cookie.slice(name.length + 1)) ? cookie : undefined);
    }
    from = end + 1;
  }
  return found;
}
