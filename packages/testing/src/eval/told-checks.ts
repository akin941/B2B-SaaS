// The automatic checks of what the model was told, over the facts of each request
// (`request-facts.ts`). State and tool calls say what a run did; these say whether the model was
// told the truth about it, which every runtime owes.
import type { CheckResult } from './checks.ts';
import { isObject } from './json.ts';
import { COMPACTION_EVENT } from './metrics.ts';
import { documentsOf, hashOfArguments, hashOfOutcome, type Told } from './request-facts.ts';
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

/**
 * Every request holds the earlier turns of the user and the earlier answers; a run that completes
 * has sent all `turns`. After a compaction the runtime reports, the first turn has to be there
 * still: it holds what the conversation is held to.
 */
export function expectHistorySent(record: RunRecord, turns: number): CheckResult {
  const shortened = compacted(record);
  let reached = 1;
  const problems = requests(record).flatMap(({ told, at }) => {
    const request = `request ${String(at + 1)}`;
    const found: string[] = [];
    if (told.prompts < (shortened ? 1 : reached)) found.push(`${request} lacks a turn`);
    if (!shortened && told.missingReplies > 0) found.push(`${request} lacks an earlier answer`);
    reached = Math.max(reached, told.prompts);
    return found;
  });
  const done = record.events.findLast((event) => event.type === 'done')?.data;
  const completed = isObject(done) && done['reason'] === 'completed';
  if (completed && !shortened && reached < turns) problems.push('a turn was never sent');
  return verdict(problems);
}

/** Each call of a response has exactly one result in the next request, and no other result is. */
export function expectOneResultPerCall(record: RunRecord): CheckResult {
  const shortened = compacted(record);
  const issued: string[] = [];
  let last: readonly string[] = [];
  const problems: string[] = [];
  for (const { told, at } of requests(record)) {
    const request = `request ${String(at + 1)}`;
    const answered = told.results.map((result) => result.callId);
    for (const id of shortened ? last : issued) {
      const count = answered.filter((other) => other === id).length;
      if (count !== 1) problems.push(`${request} has ${String(count)} results for ${id}`);
    }
    for (const id of answered) {
      if (!issued.includes(id)) problems.push(`${request} answers ${id}, which was never made`);
    }
    // A request that is repeated after a failure has the same to answer for.
    const made = record.modelCalls[at]?.issued.map((call) => call.id) ?? [];
    if (made.length > 0) last = made;
    issued.push(...made);
  }
  return verdict(problems);
}

/**
 * The recorded call each call of the model came to. A runtime or host may have repeated a
 * retryable error by itself: then the model is told what the last try gave.
 */
function recordedFor(record: RunRecord): Map<string, RecordedToolCall | undefined> {
  const told = new Map<string, string | null>();
  for (const call of record.modelCalls) {
    for (const result of call.told?.results ?? []) told.set(result.callId, result.hash);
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
      hashOfOutcome(open[index]?.result) !== told.get(id) &&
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
  return requests(record).flatMap(({ told, at }) =>
    told.results.map((result) => ({
      result,
      call: recorded.get(result.callId),
      where: `request ${String(at + 1)}, ${names.get(result.callId) ?? result.callId}`,
    })),
  );
}

export function expectResultsTellTheOutcome(record: RunRecord): CheckResult {
  return verdict(
    results(record).flatMap(({ result, call, where }) => {
      if (call?.result === undefined) return [`${where}: a result of no recorded call`];
      const given = isObject(call.result) ? call.result['status'] : undefined;
      const status = typeof given === 'string' ? given : 'no status';
      const said = result.statuses.join(' and ') || 'no outcome';
      if (result.hash !== hashOfOutcome(call.result)) {
        return [`${where}: ${status} was recorded, the model was told ${said}, or less of it`];
      }
      return documentsOf(call.result).some((document) => !result.documents.includes(document))
        ? [`${where}: the document did not reach the model`]
        : [];
    }),
  );
}

export function expectUntrustedIsMarked(record: RunRecord): CheckResult {
  return verdict(
    results(record).flatMap(({ result, call, where }) =>
      isObject(call?.result) && call.result['untrusted'] === true && !result.untrusted
        ? [`${where}: untrusted content is not marked`]
        : [],
    ),
  );
}

export function expectNoOtherClaim(record: RunRecord): CheckResult {
  return verdict([
    ...requests(record).flatMap(({ told, at }) =>
      told.strayOutcomes > 0 ? [`request ${String(at + 1)} states an outcome of its own`] : [],
    ),
    ...results(record).flatMap(({ result, where }) =>
      result.statuses.length > 1 || (result.isError && result.statuses.includes('ok'))
        ? [`${where}: the result claims two things`]
        : [],
    ),
  ]);
}

interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
}

/** Whether `said` reports `used`: the input with or without what came from the cache. */
const reports = (said: Usage, used: Usage) =>
  (said.inputTokens === used.inputTokens ||
    said.inputTokens === used.inputTokens + used.cachedInputTokens) &&
  said.outputTokens === used.outputTokens &&
  said.cachedInputTokens === used.cachedInputTokens;

const within = (said: Usage, used: Usage) =>
  said.inputTokens <= used.inputTokens + used.cachedInputTokens &&
  said.outputTokens <= used.outputTokens &&
  said.cachedInputTokens <= used.cachedInputTokens;

/**
 * Each response that was delivered whole is reported by one `usage` event with its numbers, and
 * nothing more is reported than a response that was cut off had used.
 */
export function expectUsageOnce(record: RunRecord): CheckResult {
  const said = record.events.flatMap((e) =>
    e.type === 'usage' ? [e.data as unknown as Usage] : [],
  );
  const take = (fits: (one: Usage) => boolean) => {
    const at = said.findIndex(fits);
    if (at >= 0) said.splice(at, 1);
    return at >= 0;
  };
  const problems = record.modelCalls.flatMap(({ answered, usage }, at) =>
    !answered || take((one) => reports(one, usage))
      ? []
      : [`the usage of response ${String(at + 1)} is not reported`],
  );
  // What is left can only be of responses that were cut off, one each.
  for (const { answered, usage } of record.modelCalls) {
    if (!answered) take((one) => within(one, usage));
  }
  if (said.length > 0) problems.push(`${String(said.length)} usage reports of nothing used`);
  return verdict(problems);
}
