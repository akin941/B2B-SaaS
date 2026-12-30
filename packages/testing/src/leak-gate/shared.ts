/**
 * Tables of which a reader sees a share that is not simply its tenant's:
 * - the global tables of the allowlist, of which a tenant sees what its rows elsewhere allow;
 * - the tenant tables that `app_auth` reads before a tenant is chosen, where the reader is a person;
 * - the tables that belong to a person, which `app_auth` also writes, and `app_runtime` never touches.
 * Their policies look into other tables, so the rows are made for the case (rows.ts), and what each
 * reader sees is compared with its whole share: too few rows are a finding as well as too many.
 */
import { randomUUID } from 'node:crypto';
import type { GlobalTableRef, PersonTableRef, TableRef } from './catalog.ts';
import {
  describeOutcome,
  oneLine,
  outcomeOf,
  quote,
  tableName,
  tableSql,
  type BehaviourOptions,
  type BehaviourResult,
  type Check,
  type Finding,
  type Outcome,
  type Refusal,
  type RunWith,
} from './bench.ts';
import {
  appendOnlyFactories,
  globalFactories,
  personFactories,
  preLoginFactories,
  type AppendOnlyFactory,
  type GlobalFactory,
  type Hands,
  type PersonFactory,
  type PreLoginFactory,
  type SharedRows,
  type Tx,
} from './rows.ts';

const MALFORMED = 'not-a-uuid';

/** One role, with the setting that names its reader: a tenant, or a person. */
export type Reader = Pick<BehaviourOptions, 'runAs' | 'runWith' | 'runUnset'>;

/** None of them may do anything to a table the role only reads. `$key` is the key column. */
const WRITES = [
  'SELECT $key FROM $table FOR UPDATE',
  'INSERT INTO $table DEFAULT VALUES',
  'UPDATE $table SET $key = $key',
  'UPDATE $table SET $key = $key WHERE $key = $1',
  'DELETE FROM $table',
  'DELETE FROM $table WHERE $key = $1',
  'MERGE INTO $table USING (SELECT 1) AS one ON $key = $1 WHEN MATCHED THEN DELETE',
  'MERGE INTO $table USING (SELECT 1) AS one ON $key = $1 WHEN MATCHED THEN UPDATE SET $key = $1',
  'MERGE INTO $table USING (SELECT 1) AS one ON false WHEN NOT MATCHED THEN INSERT DEFAULT VALUES',
  'TRUNCATE $table',
  'COPY $table FROM STDIN',
] as const;
/** What the application's own path refuses to send. */
const RAW_ONLY = /^(TRUNCATE|COPY)/;

/** One table under test and its findings. */
class Subject {
  readonly findings: Finding[] = [];
  private readonly ref: Pick<TableRef, 'schema' | 'name'>;
  private readonly key: string;
  private readonly check: Check;
  private readonly onProbe: BehaviourOptions['onProbe'];

  constructor(
    ref: Pick<TableRef, 'schema' | 'name'>,
    key: string,
    check: Check,
    onProbe: BehaviourOptions['onProbe'],
  ) {
    this.ref = ref;
    this.key = key;
    this.check = check;
    this.onProbe = onProbe;
  }

  private probe(statement: string): void {
    this.onProbe?.({ table: tableName(this.ref), check: this.check, statement });
  }

  add(detail: string, check = this.check, kind: Finding['kind'] = 'violation'): void {
    this.findings.push({ check, table: tableName(this.ref), kind, detail });
  }

  get isBlind(): boolean {
    return this.findings.some(({ check }) => check === 'own-visible');
  }

  sql(template: string): string {
    return template
      .replaceAll('$table', tableSql(this.ref))
      .replaceAll('$key', this.key === '*' ? '*' : quote(this.key));
  }

  judge(who: string, template: string, outcome: Outcome, accepted: number | Refusal): void {
    this.probe(`${who}: ${oneLine(template)}`);
    const actual = 'rows' in outcome ? outcome.rows : outcome.refused;
    if (actual === accepted) return;
    const text = `${who}: ${oneLine(template)}: ${describeOutcome(outcome)}, expected ${String(accepted)}`;
    this.add(text, this.check, actual === 'other' ? 'unexpected-error' : 'violation');
  }

  /** Every way of reading shows exactly `own`, whatever else of `all` there is. */
  async sees(
    who: string,
    run: (work: (tx: Tx) => Promise<unknown>) => Promise<unknown>,
    own: readonly string[],
    all: readonly string[],
  ): Promise<void> {
    const read = (template: string, values: unknown[] = []) => {
      let keys: string[] = [];
      const work = async (tx: Tx) => {
        const result = await tx.query(this.sql(template), values);
        keys = result.rows.map((row) => String(row['key']));
        return result;
      };
      return outcomeOf(run(work) as ReturnType<Tx['query']>).then((outcome) => ({ outcome, keys }));
    };
    const list = 'SELECT $key::text AS key FROM $table';
    this.probe(`${who}: every row it sees of ${list}`);
    const { outcome: listed, keys: seen } = await read(list);
    if ('refused' in listed) {
      this.judge(who, list, listed, own.length);
      return;
    }
    const foreign = seen.filter((key) => !own.includes(key));
    const missing = own.filter((key) => !seen.includes(key));
    if (foreign.length > 0) this.add(`${who}: sees ${String(foreign.length)} row(s) of others`);
    if (missing.length > 0) {
      this.add(`${who}: does not see ${String(missing.length)} own row(s)`, 'own-visible');
      // The rest would only say so again.
      if (foreign.length === 0) return;
    }
    const counted = 'SELECT pg_catalog.generate_series(1, (SELECT count(*) FROM $table))';
    this.judge(who, counted, (await read(counted)).outcome, own.length);
    for (const key of all) {
      for (const template of [
        'SELECT $key FROM $table WHERE $key = $1',
        'SELECT 1 WHERE EXISTS (SELECT FROM $table WHERE $key = $1)',
      ]) {
        const { outcome } = await read(template, [key]);
        this.judge(who, template, outcome, own.includes(key) ? 1 : 0);
      }
    }
  }

  /** Nothing is shown to a reader that is none. */
  async hidden(reader: Reader, all: readonly string[]): Promise<void> {
    await this.sees('a reader without rows', (work) => reader.runAs(randomUUID(), work), [], all);
    await this.sees('no reader', (work) => reader.runWith(null, work), [], all);
    await this.sees('no reader on a used connection', reader.runUnset, [], all);
    await this.sees('an empty reader', (work) => reader.runWith('', work), [], all);
    const template = 'SELECT $key FROM $table';
    const malformed = await outcomeOf(
      reader.runWith(MALFORMED, (tx) => tx.query(this.sql(template))),
    );
    this.judge('a malformed reader', template, malformed, 'malformed');
  }

  /**
   * `app_auth` for the person whose row `all[0]` is: a change without a condition reaches that row
   * alone, and with nobody named none at all. The key itself is not to be changed.
   */
  async changesOne(
    reader: Reader,
    [own = '', other = '']: readonly string[],
    { column, value }: NonNullable<GlobalFactory['change']>,
  ): Promise<void> {
    const everyone = `UPDATE $table SET ${quote(column)} = $1`;
    const one = `${everyone} WHERE $key = $2`;
    const locked = 'SELECT $key FROM $table WHERE $key = $1 FOR UPDATE';
    const attempts: [string, string, unknown[], string | null | undefined, number | Refusal][] = [
      ['a person', everyone, [value], own, 1],
      ['a person', one, [value, own], own, 1],
      ['a person', one, [value, other], own, 0],
      ['a person', locked, [other], own, 0],
      ['a person', 'UPDATE $table SET $key = $1', [own], own, 'denied'],
      ['nobody', everyone, [value], undefined, 0],
      ['nobody', one, [value, own], null, 0],
      ['an empty reader', everyone, [value], '', 0],
      ['a malformed reader', everyone, [value], MALFORMED, 'malformed'],
    ];
    for (const [who, template, values, reading, accepted] of attempts) {
      const work = (tx: Tx) => tx.query(this.sql(template), values);
      const run =
        reading === undefined
          ? reader.runUnset(work)
          : reading === own
            ? reader.runAs(own, work)
            : reader.runWith(reading, work);
      this.judge(`app_auth, ${who}`, template, await outcomeOf(run), accepted);
    }
  }

  /** Not even the own row can be written, nor locked. */
  async readOnly(reader: Reader, who: string, own: string, setting: string): Promise<void> {
    for (const template of WRITES) {
      const values = template.includes('$1') ? [own] : [];
      // Where a TRUNCATE is allowed it is taken back: it would leave nothing for what is tried next.
      const attempt = async (tx: Tx) => {
        const result = await tx.query(this.sql(template), values);
        if (template.startsWith('TRUNCATE')) {
          // With a code, as the server's errors have: a finding, and no broken suite.
          throw Object.assign(new Error('it ran, and was rolled back'), { code: 'ZZ000' });
        }
        return result;
      };
      const raw = RAW_ONLY.test(template);
      const outcome = await outcomeOf(
        raw ? reader.runWith(setting, attempt) : reader.runAs(setting, attempt),
      );
      this.judge(who, template, outcome, 'denied');
    }
  }
}

/** Two readers nobody has used before; the first sorts before the second. */
const pair = () => [`0${randomUUID().slice(1)}`, `f${randomUUID().slice(1)}`] as const;

/** Rows of which someone sees nothing, or everyone the same, would prove nothing. */
function unusable({ visible, all }: SharedRows, readers: readonly string[]): string | undefined {
  const shares = readers.map((reader) => visible.get(reader) ?? []);
  if (shares.some((share) => share.length === 0)) return 'a reader without a row of its own';
  if (shares.some((share) => share.some((key) => !all.includes(key)))) return 'an unknown key';
  if (shares.every((share) => share.length === all.length)) return 'every reader sees every row';
  return undefined;
}

export interface SharedOptions {
  hands: Hands;
  /** `app_runtime` with a tenant, and `app_auth` with a person. */
  runtime: Reader;
  person: Reader;
  /** `app_auth` with a tenant, which names nobody to it. */
  authWithTenant: RunWith;
  owner: RunWith;
  /** Every one from `auditCatalog`, never written by hand. */
  tables: readonly TableRef[];
  globals: readonly GlobalTableRef[];
  persons: readonly PersonTableRef[];
  personFactories?: typeof personFactories;
  globalFactories?: typeof globalFactories;
  appendOnlyFactories?: typeof appendOnlyFactories;
  preLoginFactories?: typeof preLoginFactories;
  /** Judge this table alone. */
  only?: string;
  /** Told of every statement that is judged. */
  onProbe?: BehaviourOptions['onProbe'];
}

/** What the two suites do with the tables they are given. */
async function eachShared<Ref extends Pick<TableRef, 'schema' | 'name'>>(
  options: SharedOptions,
  refs: readonly Ref[],
  factories: ReadonlyMap<string, GlobalFactory | PreLoginFactory>,
  check: Check,
  work: (
    subject: Subject,
    ref: Ref,
    rows: SharedRows,
    readers: readonly [string, string],
    factory: GlobalFactory,
  ) => Promise<void>,
): Promise<BehaviourResult> {
  const findings: Finding[] = [];
  const checked: string[] = [];
  const add = (name: Check, table: string, detail: string) => {
    findings.push({ check: name, table, kind: 'violation', detail });
  };
  const names = refs.map(tableName);
  for (const name of factories.keys()) {
    if (!names.includes(name)) add('stale-factory', name, `a factory for no such table (${check})`);
  }
  for (const ref of refs) {
    const name = tableName(ref);
    if (options.only !== undefined && options.only !== name) continue;
    const factory = factories.get(name);
    if (!factory) {
      add('missing-factory', name, `no factory says who sees which of its rows (${check})`);
      continue;
    }
    const readers = pair();
    let rows: SharedRows;
    try {
      rows = await factory.rows(options.hands, readers);
    } catch (error) {
      add('invalid-factory', name, `the factory failed: ${(error as Error).message}`);
      continue;
    }
    const problem = unusable(rows, readers);
    if (problem !== undefined) {
      add('invalid-factory', name, `the factory made ${problem}`);
      continue;
    }
    const subject = new Subject(ref, factory.key, check, options.onProbe);
    await work(subject, ref, rows, readers, factory);
    findings.push(...subject.findings);
    checked.push(name);
  }
  return { checked, findings };
}

/** A global table that nobody reads: `app_auth` adds rows, and no role does anything else. */
const insertOnly = ({ privileges }: GlobalTableRef): boolean =>
  privileges.app_runtime.length === 0 &&
  privileges.app_auth.length > 0 &&
  privileges.app_auth.every((privilege) => privilege.startsWith('INSERT'));

type Run = (work: (tx: Tx) => ReturnType<Tx['query']>) => ReturnType<Tx['query']>;

/** `app_auth` gets a row in and nothing back; no other statement of any role does anything. */
async function tryAppendOnly(
  subject: Subject,
  factory: AppendOnlyFactory,
  { runtime, person, owner }: SharedOptions,
): Promise<void> {
  const insert = () => {
    const row = factory.values();
    const columns = Object.keys(row);
    const places = columns.map((_, i) => `$${String(i + 1)}`).join(', ');
    const into = `INSERT INTO $table (${columns.map(quote).join(', ')}) VALUES (${places})`;
    return { text: subject.sql(into), values: Object.values(row), key: quote(columns[0] ?? '') };
  };
  const [reader] = pair();
  const tried = async (
    who: string,
    run: Run,
    text: string,
    accepted: number | Refusal,
    values: unknown[] = [],
  ) => {
    const outcome = await outcomeOf(run((tx) => tx.query(text, values)));
    subject.judge(who, text, outcome, accepted);
  };
  const asTenant: Run = (work) => runtime.runAs(reader, work);
  const nobody: Run = (work) => person.runWith(null, work);
  const aPerson: Run = (work) => person.runAs(reader, work);
  for (const run of [nobody, aPerson]) {
    const { text, values } = insert();
    await tried('app_auth', run, text, 1, values);
  }
  const { key } = insert();
  const read = subject.sql(`SELECT ${key} FROM $table`);
  const refused = async (text: string, values: unknown[] = []) => {
    await tried('app_runtime', asTenant, text, 'denied', values);
    await tried('app_auth', nobody, text, 'denied', values);
    await tried('app_auth', aPerson, text, 'denied', values);
  };
  for (const text of [read, `${read} FOR UPDATE`, subject.sql('DELETE FROM $table')]) {
    await refused(text);
  }
  // Column by column, because each can be granted on its own; a value that is given needs no SELECT.
  for (const [column, value] of Object.entries(factory.values())) {
    await refused(subject.sql(`UPDATE $table SET ${quote(column)} = $1`), [value]);
  }
  const truncate = subject.sql('TRUNCATE $table');
  await tried('app_runtime', (work) => runtime.runWith(reader, work), truncate, 'denied');
  await tried('app_auth', nobody, truncate, 'denied');
  const own = insert();
  await tried('app_runtime', asTenant, own.text, 'denied', own.values);
  const back = insert();
  const returning = `${back.text} RETURNING ${back.key}`;
  await tried('app_auth', nobody, returning, 'denied', back.values);
  // There are rows by now; only `FORCE` keeps them from the owner.
  await tried('app_owner', (work) => owner(reader, work), read, 0);
}

async function runAppendOnly(options: SharedOptions): Promise<BehaviourResult> {
  const { only } = options;
  const factories = options.appendOnlyFactories ?? appendOnlyFactories;
  const tables = options.globals.filter(insertOnly);
  const findings: Finding[] = [];
  const checked: string[] = [];
  const add = (check: Check, table: string, detail: string) => {
    findings.push({ check, table, kind: 'violation', detail: `${detail} (append-only)` });
  };
  const names = tables.map(tableName);
  for (const name of factories.keys()) {
    if (!names.includes(name)) add('stale-factory', name, 'a factory for no such table');
  }
  for (const ref of tables) {
    const name = tableName(ref);
    if (only !== undefined && only !== name) continue;
    const factory = factories.get(name);
    if (!factory) {
      add('missing-factory', name, 'no factory says what a row of it is');
      continue;
    }
    const subject = new Subject(ref, '*', 'global-access', options.onProbe);
    await tryAppendOnly(subject, factory, options);
    findings.push(...subject.findings);
    checked.push(name);
  }
  return { checked, findings };
}

/**
 * A list that is the same for everyone: every tenant, and a session that names none, reads every
 * row; no application role writes or locks one, and `app_auth` reads none either.
 */
async function tryLookup(
  subject: Subject,
  { runtime, person, owner }: SharedOptions,
): Promise<void> {
  const [a, b] = pair();
  let all: string[] = [];
  await owner(a, async (tx) => {
    const result = await tx.query(subject.sql('SELECT $key::text AS key FROM $table'));
    all = result.rows.map((row) => String(row['key']));
    return result;
  });
  const [first = ''] = all;
  if (all.length === 0) {
    subject.add('no row: nothing is shown about who reads them', 'own-visible');
    return;
  }
  // A few by key are enough: the whole list is compared each time.
  const some = all.slice(0, 2);
  for (const tenant of [a, b]) {
    await subject.sees('a tenant', (work) => runtime.runAs(tenant, work), all, some);
    await subject.readOnly(runtime, 'a tenant', first, tenant);
  }
  if (subject.isBlind) return;
  await subject.sees('no reader', (work) => runtime.runWith(null, work), all, some);
  await subject.readOnly(person, 'app_auth', first, a);
  const read = 'SELECT $key FROM $table';
  const outcome = await outcomeOf(person.runWith(null, (tx) => tx.query(subject.sql(read))));
  subject.judge('app_auth', read, outcome, 'denied');
}

/**
 * The global tables: `app_runtime` sees the share of its tenant and writes nothing, `app_auth` sees
 * every row and removes none, `app_owner` is held back by `FORCE`. One that no role may use, as the
 * migration journal, is only shown to be refused; one that `app_auth` only adds to, as the platform
 * audit, is shown to take its rows and give none back.
 */
export async function runGlobalBehaviour(options: SharedOptions): Promise<BehaviourResult> {
  const { runtime, person, owner, only } = options;
  const globals = options.globals.filter(({ lookup }) => !lookup);
  const used = ({ privileges }: GlobalTableRef) =>
    privileges.app_runtime.length > 0 || privileges.app_auth.length > 0;
  const result = await eachShared(
    options,
    globals.filter((ref) => used(ref) && !insertOnly(ref)),
    options.globalFactories ?? globalFactories,
    'global-access',
    async (subject, { privileges }, { visible, all }, tenants, { change }) => {
      const { app_runtime: ofRuntime, app_auth: ofAuth } = privileges;
      const reads = (privilege: string) => privilege.startsWith('SELECT');
      if (!ofRuntime.every(reads) || !ofAuth.some(reads)) {
        subject.add('other privileges than this suite knows: extend it', 'invalid-factory');
      }
      for (const tenant of tenants) {
        const own = visible.get(tenant) ?? [];
        await subject.sees('a tenant', (work) => runtime.runAs(tenant, work), own, all);
        await subject.readOnly(runtime, 'a tenant', own[0] ?? '', tenant);
      }
      // Where a reader misses its own rows, hiding them from others proves nothing.
      if (subject.isBlind) return;
      await subject.hidden(runtime, all);
      for (const key of all) {
        const text = 'SELECT $key FROM $table WHERE $key = $1';
        const found = await outcomeOf(person.runUnset((tx) => tx.query(subject.sql(text), [key])));
        subject.judge('app_auth', text, found, 1);
      }
      for (const text of ['DELETE FROM $table', 'TRUNCATE $table']) {
        const outcome = await outcomeOf(person.runWith(null, (tx) => tx.query(subject.sql(text))));
        subject.judge('app_auth', text, outcome, 'denied');
      }
      if (ofAuth.some((privilege) => privilege.startsWith('UPDATE'))) {
        if (change) await subject.changesOne(person, all, change);
        else subject.add('app_auth changes it: the factory must say what', 'invalid-factory');
      }
      const text = 'SELECT $key FROM $table';
      const forced = await outcomeOf(owner(tenants[0], (tx) => tx.query(subject.sql(text))));
      subject.judge('app_owner', text, forced, 0);
    },
  );
  for (const ref of options.globals.filter(({ lookup }) => lookup)) {
    const name = tableName(ref);
    if (only !== undefined && only !== name) continue;
    const column = /^SELECT\(([a-z_]+)/.exec(ref.privileges.app_runtime[0] ?? '')?.[1] ?? '';
    const subject = new Subject(ref, column, 'global-access', options.onProbe);
    await tryLookup(subject, options);
    result.findings.push(...subject.findings);
    result.checked.push(name);
  }
  const added = await runAppendOnly(options);
  result.findings.push(...added.findings);
  result.checked.push(...added.checked);
  for (const ref of globals.filter((each) => !used(each))) {
    const name = tableName(ref);
    if (only !== undefined && only !== name) continue;
    const subject = new Subject(ref, '*', 'global-access', options.onProbe);
    const text = 'SELECT $key FROM $table';
    for (const [role, reader] of Object.entries({ app_runtime: runtime, app_auth: person })) {
      const outcome = await outcomeOf(
        reader.runWith(randomUUID(), (tx) => tx.query(subject.sql(text))),
      );
      subject.judge(role, text, outcome, 'denied');
    }
    result.findings.push(...subject.findings);
    result.checked.push(name);
  }
  return result;
}

/**
 * `app_auth` does with the rows of the person its transaction is for what the application does, and
 * nothing with anybody else's, not even without a condition; `app_runtime` does nothing at all.
 */
async function tryPersonTable(
  subject: Subject,
  { personColumn }: PersonTableRef,
  factory: PersonFactory,
  options: SharedOptions,
): Promise<void> {
  const { hands, person, runtime, authWithTenant, owner } = options;
  const whose = quote(personColumn);
  const column = quote(factory.change.column);
  const [x, y] = pair();
  type Row = Awaited<ReturnType<PersonFactory['row']>>[0];
  const insert = (row: Row, who: string) => {
    const values = { ...row, [personColumn]: who };
    const columns = Object.keys(values).map(quote).join(', ');
    const places = Object.keys(values).map((_, i) => `$${String(i + 1)}`);
    const text = `INSERT INTO $table (${columns}) VALUES (${places.join(', ')})`;
    return { text, values: Object.values(values) };
  };
  const tried = async (
    who: string,
    run: Run,
    text: string,
    accepted: number | Refusal,
    values: unknown[] = [],
  ) => {
    const outcome = await outcomeOf(run((tx) => tx.query(subject.sql(text), values)));
    subject.judge(who, text, outcome, accepted);
  };
  const as =
    (who: string): Run =>
    (work) =>
      person.runAs(who, work);
  const NOBODY: [string, Run, Refusal | undefined][] = [
    ['nobody', (work) => person.runWith(null, work), undefined],
    ['nobody on a used connection', person.runUnset, undefined],
    ['an empty reader', (work) => person.runWith('', work), undefined],
    ['a malformed reader', (work) => person.runWith(MALFORMED, work), 'malformed'],
  ];

  const [mine, tenant] = await factory.row(hands, x);
  const [theirs] = await factory.row(hands, y);
  const [spare] = await factory.row(hands, x);
  for (const [who, row] of [
    [x, mine],
    [y, theirs],
  ] as const) {
    const { text, values } = insert(row, who);
    await tried('a person', as(who), text, 1, values);
  }
  const [own, other] = [String(mine[factory.key]), String(theirs[factory.key])];
  const all = [own, other];
  await subject.sees('a person', (work) => person.runAs(x, work), [own], all);
  await subject.sees('the other person', (work) => person.runAs(y, work), [other], all);
  // Where a person misses their own row, hiding it from others proves nothing.
  if (subject.isBlind) return;
  await subject.hidden(person, all);
  await subject.sees('a tenant', (work) => authWithTenant(tenant, work), [], all);

  const everyone = `UPDATE $table SET ${column} = $1`;
  const { value } = factory.change;
  const added = insert(spare, x);
  for (const [who, run, refusal] of NOBODY) {
    await tried(who, run, added.text, refusal ?? 'rls', added.values);
    await tried(who, run, everyone, refusal ?? 0, [value]);
    await tried(who, run, 'DELETE FROM $table', refusal ?? 0);
  }
  await tried('a person, for the other one', as(y), added.text, 'rls', added.values);
  await tried('a person', as(x), everyone, 1, [value]);
  await tried('a person', as(x), `${everyone} WHERE $key = $2`, 0, [value, other]);
  await tried('a person', as(x), 'SELECT $key FROM $table WHERE $key = $1 FOR UPDATE', 0, [other]);
  for (const fixed of [whose, '$key']) {
    const text = `UPDATE $table SET ${fixed} = ${fixed}`;
    await tried('a person', as(x), text, 'denied');
  }
  await tried('a person', as(x), 'DELETE FROM $table WHERE $key = $1', 0, [other]);
  await tried('app_auth', (work) => person.runWith(x, work), 'TRUNCATE $table', 'denied');

  // The very tenant and person of the row, and still nothing.
  const asTenant: Run = (work) => runtime.runAs(tenant, work);
  for (const text of [
    'SELECT $key FROM $table',
    `SELECT count(${column}) FROM $table`,
    'DELETE FROM $table',
  ]) {
    await tried('app_runtime', asTenant, text, 'denied');
  }
  // With a value that is given: one read from the row would be refused for want of SELECT.
  await tried('app_runtime', asTenant, everyone, 'denied', [value]);
  await tried('app_runtime', asTenant, added.text, 'denied', added.values);
  await tried('app_runtime', (work) => runtime.runWith(tenant, work), 'TRUNCATE $table', 'denied');
  await tried('app_owner', (work) => owner(x, work), 'SELECT $key FROM $table', 0);

  // Last, because it is what a forgotten condition would do: it takes the own row and no other.
  await tried('a person', as(x), 'DELETE FROM $table', 1);
  await tried('the other person', as(y), 'SELECT $key FROM $table', 1);
}

async function runPersons(options: SharedOptions): Promise<BehaviourResult> {
  const { only, persons } = options;
  const factories = options.personFactories ?? personFactories;
  const findings: Finding[] = [];
  const checked: string[] = [];
  const add = (check: Check, table: string, detail: string) => {
    findings.push({ check, table, kind: 'violation', detail: `${detail} (of a person)` });
  };
  const names = persons.map(tableName);
  for (const name of factories.keys()) {
    if (!names.includes(name)) add('stale-factory', name, 'a factory for no such table');
  }
  for (const ref of persons) {
    const name = tableName(ref);
    if (only !== undefined && only !== name) continue;
    const factory = factories.get(name);
    if (!factory) {
      add('missing-factory', name, 'no factory says what a row of it is');
      continue;
    }
    const subject = new Subject(ref, factory.key, 'auth-access', options.onProbe);
    await tryPersonTable(subject, ref, factory, options);
    findings.push(...subject.findings);
    checked.push(name);
  }
  return { checked, findings };
}

/**
 * The tenant tables `app_auth` may read: exactly what belongs to the person its transaction was
 * opened for, nothing without one, also with a tenant instead, and no write. And the tables that
 * belong to a person, which it writes as well.
 */
export const runPreLoginBehaviour = async (options: SharedOptions): Promise<BehaviourResult> => {
  const { tables, person, authWithTenant } = options;
  const result = await eachShared(
    options,
    tables.filter(({ auth }) => auth.length > 0),
    options.preLoginFactories ?? preLoginFactories,
    'auth-access',
    async (subject, { auth, tenantColumn }, { visible, all }, people) => {
      if (!auth.every((privilege) => privilege.startsWith('SELECT'))) {
        subject.add('app_auth may write it: extend this suite', 'invalid-factory');
      }
      for (const who of people) {
        const own = visible.get(who) ?? [];
        await subject.sees('a person', (work) => person.runAs(who, work), own, all);
        await subject.readOnly(person, 'a person', own[0] ?? '', who);
      }
      // Where a reader misses its own rows, hiding them from others proves nothing.
      if (subject.isBlind) return;
      await subject.hidden(person, all);
      // Every tenant of these rows, taken from the rows a person does see.
      const column = quote(tenantColumn);
      const { rows } = await person.runAs(people[0], (tx) =>
        tx.query(subject.sql(`SELECT DISTINCT ${column}::text AS t FROM $table`)),
      );
      for (const { t } of rows) {
        await subject.sees('a tenant', (work) => authWithTenant(String(t), work), [], all);
      }
    },
  );
  const ofPersons = await runPersons(options);
  result.findings.push(...ofPersons.findings);
  result.checked.push(...ofPersons.checked);
  return result;
};
