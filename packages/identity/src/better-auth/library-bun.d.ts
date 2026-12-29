// The types of better-auth name the database of another runtime, which we do not use.
declare module 'bun:sqlite' {
  export type Database = never;
}
