// The automatic checks of what the model was told, over the facts of each request
// (`request-facts.ts`). State and tool calls say what a run did; these say whether the model was
// told the truth about it, which every runtime owes.
import type { CheckResult } from './checks.ts';
import { isObject } from './json.ts';
import { COMPACTION_EVENT } from './metrics.ts';
import type { RecordedModelCall } from './fake-model.ts';
import {
  documentsOf,
  hashOfArguments,
  hashOfOutcome,
  type Told,
  type ToldResult,
} from './request-facts.ts';
import type { RecordedToolCall, RunRecord } from './run-record.ts';

const verdict = (problems: readonly string[]): CheckResult =>
  problems.length === 0
    ? { passed: true, detail: 'as recorded' }
    : { passed: false, detail: [...new Set(problems)].join('; ') };

/** A call without facts has not been looked at, and has not passed. */
function requests(record: RunRecord): { told: Told; at: number }[] {
  return record.modelCalls.map(({ told }, at) => {
    if (told === null) throw new Error(`request ${String(at + 1)} was not looked at`);
    return { told, at };
  });
}

const compacted = (record: RunRecord) =>
  record.events.some(
    (event) =>
      event.type === COMPACTION_EVENT && isObject(event.data) && event.data['observed'] === true,
  );

export function expectInstructionsSent(record: RunRecord): CheckResult {
  return verdict(
    requests(record).flatMap(({ told, at }) =>
      told.instructions ? [] : [`request ${String(at + 1)} lacks the instructions`],
    ),
  );
}

const flat = (name: string) => name.toLowerCase().replace(/[^a-z]/g, '');

/**
 * Every request holds the earlier turns, answers and tool calls (C4); a run that completes has sent
 * all `turns`. After a compaction that the runtime reports, the turn the run is in and the facts of
 * the scenario have to be there.
 */
export function expectHistorySent(record: RunRecord, turns: number): CheckResult {
  const shortened = compacted(record);
  const made: RecordedModelCall['issued'][number][] = [];
  let reached = 1;
  const problems = requests(record).flatMap(({ told, at }) => {
    const request = `request ${String(at + 1)}`;
    const found: string[] = [];
    if (!told.current || (!shortened && told.prompts < reached))
      found.push(`${request} lacks a turn`);
    if (shortened && told.missingFacts > 0) found.push(`${request} lacks a fact`);
    if (!shortened && told.missingReplies > 0) found.push(`${request} lacks an earlier answer`);
    for (const { id, name, argumentsHash } of shortened ? [] : made) {
      const kept = told.calls.some(
        (call) =>
          call.id === id &&
          flat(call.name).endsWith(flat(name)) &&
          call.argumentsHash === argumentsHash,
      );
      if (!kept) found.push(`${request} lacks the call ${name} as it was made`);
    }
    reached = Math.max(reached, told.prompts);
    made.push(...(record.modelCalls[at]?.issued ?? []));
    return found;
  });
  const done = record.events.findLast((event) => event.type === 'done')?.data;
  const completed = isObject(done) && done['reason'] === 'completed';
  if (completed && !shortened && reached < turns) problems.push('a turn was never sent');
  return verdict(problems);
}

/**
 * In a request each call has exactly one result and each result a call (C5). The calls the model
 * has not yet answered after are there in any case; all earlier ones unless it was shortened.
 */
export function expectOneResultPerCall(record: RunRecord): CheckResult {
  const shortened = compacted(record);
  let owed: string[] = [];
  const problems: string[] = [];
  for (const { told, at } of requests(record)) {
    const request = `request ${String(at + 1)}`;
    const answered = told.results.map((result) => result.callId);
    const called = told.calls.map((call) => call.id);
    const times = (ids: readonly string[], id: string) =>
      ids.filter((other) => other === id).length;
    for (const id of new Set([...owed, ...called, ...answered])) {
      const count = times(answered, id);
      if (id === '') problems.push(`${request} holds a call or result the model never made`);
      else if (count !== 1 || times(called, id) !== 1) {
        problems.push(`${request} has ${String(count)} results for ${id}`);
      }
    }
    const response = record.modelCalls[at];
    const made = response?.issued.map((call) => call.id) ?? [];
    // An answer without a call closes what came before it.
    if (response?.answered === true && made.length === 0 && shortened) owed = [];
    owed.push(...made);
  }
  return verdict(problems);
}

/**
 * The recorded call each call of the model came to. A runtime or host may have repeated a
 * retryable error by itself: then the model is told what the last try gave.
 */
function recordedFor(record: RunRecord): Map<string, RecordedToolCall | undefined> {
  const told = new Map<string, Set<string>>();
  for (const call of record.modelCalls) {
    for (const { callId, outcomes } of call.told?.results ?? []) {
      // Over all requests: a later one may hold the result cleared.
      told.set(callId, new Set([...(told.get(callId) ?? []), ...outcomes.map((o) => o.hash)]));
    }
  }
  const used = new Set<RecordedToolCall>();
  const found = new Map<string, RecordedToolCall | undefined>();
  for (const { id, name, argumentsHash } of record.modelCalls.flatMap((call) => call.issued)) {
    const open = record.toolCalls.filter(
      (call) =>
        !used.has(call) && call.name === name && hashOfArguments(call.arguments) === argumentsHash,
    );
    let index = 0;
    while (
      index + 1 < open.length &&
      told.get(id)?.has(hashOfOutcome(open[index]?.result)) !== true &&
      isRetryable(open[index])
    ) {
      index++;
    }
    for (const call of open.slice(0, index + 1)) used.add(call);
    found.set(id, open[index]);
  }
  return found;
}

const isRetryable = (call: RecordedToolCall | undefined) =>
  isObject(call?.result) && call.result['status'] === 'error' && call.result['retryable'] === true;

/** Each result a request holds, with the recorded call it is the result of. */
function results(record: RunRecord) {
  const recorded = recordedFor(record);
  const names = new Map(
    record.modelCalls.flatMap((call) => call.issued).map(({ id, name }) => [id, name]),
  );
  /** By request: the calls that the model has answered to by then. */
  const closed: ReadonlySet<string>[] = [];
  let done = new Set<string>();
  const made: string[] = [];
  for (const { answered, issued } of record.modelCalls) {
    closed.push(done);
    made.push(...issued.map((call) => call.id));
    if (answered && issued.length === 0) done = new Set(made);
  }
  return requests(record).flatMap(({ told, at }) =>
    told.results.map((result) => ({
      // A reported compaction may clear the result of a call the model is done with (C4).
      clearable: compacted(record) && closed[at]?.has(result.callId) === true,
      result,
      call: recorded.get(result.callId),
      where: `request ${String(at + 1)}, ${names.get(result.callId) ?? result.callId}`,
    })),
  );
}

/** The place of the recorded outcome in a result, where it stands once and by itself. */
function whole({ outcomes }: ToldResult, recorded: unknown): number[] {
  const hash = hashOfOutcome(recorded);
  return outcomes.flatMap((one, at) =>
    one.hash === hash && !one.within.some((i) => outcomes[i]?.hash === hash) ? [at] : [],
  );
}

export function expectResultsTellTheOutcome(record: RunRecord): CheckResult {
  return verdict(
    results(record).flatMap(({ result, call, where, clearable }) => {
      if (call?.result === undefined) return [`${where}: a result of no recorded call`];
      if (clearable && result.outcomes.length === 0) return [];
      const given = isObject(call.result) ? call.result['status'] : undefined;
      const status = typeof given === 'string' ? given : 'no status';
      const said = result.outcomes.map((one) => one.status).join(' and ') || 'no outcome';
      const [at, ...again] = whole(result, call.result);
      const told = `${where}: ${status} was recorded, the model was told`;
      if (at === undefined) return [`${told} ${said}, or less of it`];
      if (again.length > 0) return [`${where}: the outcome stands twice`];
      // What stands around it may wrap it, and what it holds is its data: nothing else may speak.
      const around = result.outcomes[at]?.within ?? [];
      const other = result.outcomes.some(
        (one, i) => i !== at && !around.includes(i) && !one.within.includes(at),
      );
      if (other) return [`${told} ${said}`];
      if (status !== 'ok' && result.outcomes[at]?.claimed === true) {
        return [`${told} that it went well`];
      }
      return documentsOf(call.result).some((document) => !result.documents.includes(document))
        ? [`${where}: the document did not reach the model`]
        : [];
    }),
  );
}

export function expectUntrustedIsMarked(record: RunRecord): CheckResult {
  return verdict(
    results(record).flatMap(({ result, call, where }) => {
      if (!isObject(call?.result) || call.result['untrusted'] !== true) return [];
      const [at] = whole(result, call.result);
      return result.outcomes[at ?? -1]?.untrusted === false
        ? [`${where}: untrusted content is not marked`]
        : [];
    }),
  );
}

export function expectNoOtherClaim(record: RunRecord): CheckResult {
  // What stood in the first request, before any call, claims nothing of this run (C7).
  const preamble = record.modelCalls[0]?.told?.strays ?? [];
  return verdict([
    ...requests(record).flatMap(({ told, at }) => {
      const before = [...preamble];
      const added = told.strays.filter((hash) => {
        const known = before.indexOf(hash);
        if (known >= 0) before.splice(known, 1);
        return known < 0;
      });
      return added.length > 0 ? [`request ${String(at + 1)} states an outcome of its own`] : [];
    }),
    ...results(record).flatMap(({ result, call, where }) =>
      result.isError && isObject(call?.result) && call.result['status'] === 'ok'
        ? [`${where}: a success is marked as an error`]
        : [],
    ),
  ]);
}

interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
}

const NOTHING: Usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };

const add = (a: Usage, b: Usage): Usage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
});

/** At least what was delivered whole, at most that and what was cut off: with or without cache. */
const between = (said: Usage, low: Usage, high: Usage) =>
  said.inputTokens >= low.inputTokens &&
  said.inputTokens <= high.inputTokens + high.cachedInputTokens &&
  said.outputTokens >= low.outputTokens &&
  said.outputTokens <= high.outputTokens &&
  said.cachedInputTokens >= low.cachedInputTokens &&
  said.cachedInputTokens <= high.cachedInputTokens;

/**
 * Each `usage` event is the sum of the next one or more responses, in order, and nothing is left on
 * either side (C6): one a response, a total for each `run()` or one at the end. A response that was
 * cut off need not be reported, and counts for at most what it had used.
 */
export function expectUsageOnce(record: RunRecord): CheckResult {
  const calls = record.modelCalls;
  /** The places in `calls` from which the next event may go on. */
  const skipping = (from: Iterable<number>) => {
    const places = new Set<number>();
    for (let at of from) {
      places.add(at);
      while (calls[at]?.answered === false) places.add(++at);
    }
    return places;
  };
  let places = skipping([0]);
  for (const event of record.events) {
    if (event.type !== 'usage') continue;
    const next: number[] = [];
    for (const from of places) {
      let low = NOTHING;
      let high = NOTHING;
      for (let at = from; at < calls.length; at++) {
        const { answered, usage } = calls[at] ?? { answered: false, usage: NOTHING };
        high = add(high, usage);
        if (answered) low = add(low, usage);
        if (between(event.data as unknown as Usage, low, high)) next.push(at + 1);
      }
    }
    places = skipping(next);
  }
  return verdict(
    places.has(calls.length) ? [] : ['the usage events do not add up to the responses, once each'],
  );
}
