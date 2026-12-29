/**
 * A statement in a DO block or a function body may run only where a row exists: in a loop, behind
 * IF EXISTS, once per row. The scratch database has no row, so nothing plans it. This is a look at
 * the text, stricter than needed: a body that says INSERT, UPDATE, DELETE or MERGE and names a
 * forced table needs that table's FORCE lifted around the place where the file runs it.
 */

/** A function or procedure of the database, as the catalog has it. */
export interface Routine {
  name: string;
  body: string;
}

export interface Table {
  schema: string;
  name: string;
}

interface Body {
  /** Of the routine it defines; a DO block has none. */
  routine?: string;
  text: string;
  start: number;
  end: number;
}

const WRITES = /\b(insert|update|delete|merge)\b/i;
const LIFT =
  /alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?([\w."]+)\s+(no\s+)?force\s+row\s+level\s+security/gi;
const COMMENT = /--[^\n]*|\/\*[\s\S]*?\*\//g;
const QUOTED = [/(\$(?:[A-Za-z_]\w*)?\$)([\s\S]*?)\1/g, /\b(?:DO|AS)\s+(')((?:[^']|'')*)'/gi];
const DEFINES = /\b(?:function|procedure)\s+([\w."]+)\s*\((?:(?!\bcreate\b|;)[\s\S])*$/i;

/**
 * What stands before a name in a definition, GRANT, REVOKE or DROP, also in a list of them. EXECUTE
 * FUNCTION is a trigger's, and counts as a call.
 */
const NAMED_ONLY =
  /(?<!\bexecute\s+)\b(?:function|procedure)\s+(?:if\s+exists\s+)?(?:[\w."]+\s*\([^()]*\)\s*,\s*)*(?:"?\w+"?\s*\.\s*)?$/i;

const plain = (name: string) => name.replaceAll('"', '').toLowerCase();
const escaped = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (name: string) => `(?<![\\w$])"?${escaped(name)}"?(?![\\w$])`;
const calls = (name: string) => new RegExp(`${word(name)}\\s*\\(`, 'gi');

/** Comments as blanks, so that every other character keeps its place. */
const blanked = (sql: string) => sql.replaceAll(COMMENT, (comment) => ' '.repeat(comment.length));

/** Every quoted body, found with and without comments: a `$$` in a comment must not hide one. */
function bodies(sql: string): Body[] {
  return [sql, blanked(sql)].flatMap((text) =>
    QUOTED.flatMap((quoted) =>
      [...text.matchAll(quoted)].map((match) => {
        const routine = DEFINES.exec(text.slice(0, match.index))?.[1];
        return {
          ...(routine === undefined ? {} : { routine: plain(routine).split('.').at(-1) ?? '' }),
          text: match[2] ?? '',
          start: match.index,
          end: match.index + match[0].length,
        };
      }),
    ),
  );
}

/** The body with the bodies of every routine it calls, and of the ones those call. */
function expanded(text: string, routines: readonly Routine[]): string {
  const seen = new Set<Routine>();
  let all = text;
  for (let grew = true; grew;) {
    grew = false;
    for (const routine of routines) {
      if (seen.has(routine) || !calls(routine.name).test(all)) continue;
      seen.add(routine);
      all += `\n${routine.body}`;
      grew = true;
    }
  }
  return all;
}

/** Lifted before `start` and not put back until after `end`. Comments lift nothing. */
function lifted(sql: string, table: Table, start: number, end: number): boolean {
  const events = [...blanked(sql).matchAll(LIFT)].filter((match) => {
    const parts = plain(match[1] ?? '').split('.');
    return parts.at(-1) === table.name && (parts.length < 2 || parts[0] === table.schema);
  });
  const before = events.filter((match) => match.index < start).at(-1);
  return before?.[2] !== undefined && events.some((m) => m.index >= end && m[2] === undefined);
}

export function unplanned(
  sql: string,
  hidden: readonly Table[],
  routines: readonly Routine[],
): string[] {
  const found = bodies(sql);
  const inBody = (at: number) => found.some((body) => at >= body.start && at < body.end);
  /** Where the file itself calls the routine, not where it defines, grants or drops it. */
  const callsOf = (name: string) =>
    [...sql.matchAll(calls(name))]
      .filter((m) => !inBody(m.index) && !NAMED_ONLY.test(sql.slice(0, m.index)))
      .map((m) => ({ start: m.index, end: m.index + m[0].length }));
  const everyRoutine = [
    ...routines,
    ...found.flatMap((b) => (b.routine === undefined ? [] : [{ name: b.routine, body: b.text }])),
  ];
  const runs = [
    // A DO block runs where it stands; a routine where it is called, or else where it is made.
    ...found.map((body) => {
      const at = body.routine === undefined ? [] : callsOf(body.routine);
      return { text: body.text, at: at.length > 0 ? at : [body] };
    }),
    ...routines.map((routine) => ({ text: routine.body, at: callsOf(routine.name) })),
  ];
  const problems = runs.flatMap(({ text, at }) => {
    const all = expanded(text, everyRoutine);
    if (!WRITES.test(all)) return [];
    return hidden
      .filter((table) => new RegExp(word(table.name), 'i').test(all))
      .filter((table) => !at.every(({ start, end }) => lifted(sql, table, start, end)))
      .map(
        ({ schema, name }) =>
          `${schema}.${name}: a DO block or function of the file writes rows and names it; a ` +
          'statement that only runs where a row exists is not seen, so put NO FORCE before it ' +
          'and FORCE after it',
      );
  });
  return [...new Set(problems)];
}
