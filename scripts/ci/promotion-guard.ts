/**
 * Decides whether a change may be promoted to `main`.
 * argv[2]: file holding the JSON printed by classify-critical.
 * argv[3..]: files holding the JSON written by test-tamper, at least one.
 *
 * A change that is not critical and has no test-tamper finding passes. Any other change passes only
 * in the run that the approval itself triggered (`labeled` with `owner-approved`), so that an approval never covers
 * a later commit, and only if the GitHub API confirms that the label is still on the pull request
 * and that its head is still the judged commit (a re-run replays an old event).
 *
 * Environment: PR_LABELS (JSON array of names), EVENT_ACTION, EVENT_LABEL, HEAD_SHA, PR_NUMBER,
 * GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_API_URL.
 */
import { readFileSync } from 'node:fs';

const APPROVAL_LABEL = 'owner-approved';
const LISTED = 20;
const API_TIMEOUT_MS = 10_000;

interface Classification {
  critical: boolean;
  matches: { path: string; pattern: string }[];
}

interface Finding {
  rule: string;
  path: string;
  detail: string;
}

interface Event {
  action: string;
  label: string;
  labels: string[];
  headSha: string;
}

interface Live {
  labels: string[];
  headSha: string;
}

/** Why the triggering event is not an approval; undefined if it is one. */
function eventRefusal({ action, label, labels }: Event): string | undefined {
  if (action !== 'labeled' || label !== APPROVAL_LABEL || !labels.includes(APPROVAL_LABEL)) {
    return `this run was not started by adding the label ${APPROVAL_LABEL} to the latest commit`;
  }
  return undefined;
}

/** Why the approval no longer holds; undefined if it still does. */
function liveRefusal({ headSha }: Event, live: Live): string | undefined {
  if (!live.labels.includes(APPROVAL_LABEL)) {
    return `the label ${APPROVAL_LABEL} is no longer on the pull request`;
  }
  if (live.headSha !== headSha) {
    return 'the pull request has a newer head commit than the one judged here';
  }
  return undefined;
}

function required(name: string, format: RegExp): string {
  const value = process.env[name] ?? '';
  // The value is not printed: one of these is a token.
  if (!format.test(value)) throw new Error(`${name} is missing or malformed`);
  return value;
}

/** The pull request as it is now. Anything unexpected is an error. */
async function fetchLive(): Promise<Live> {
  const api = required('GITHUB_API_URL', /^https?:\/\/\S+$/);
  const repository = required('GITHUB_REPOSITORY', /^[\w.-]+\/[\w.-]+$/);
  const number = required('PR_NUMBER', /^[1-9]\d*$/);
  const token = required('GITHUB_TOKEN', /^\S+$/);
  const response = await fetch(`${api}/repos/${repository}/pulls/${number}`, {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (response.status !== 200) {
    throw new Error(`the GitHub API answered ${String(response.status)}`);
  }
  const body = (await response.json()) as {
    labels?: { name?: unknown }[];
    head?: { sha?: unknown };
  } | null;
  const labels = Array.isArray(body?.labels) ? body.labels.map((label) => label.name) : undefined;
  const headSha = body?.head?.sha;
  if (!labels?.every((name) => typeof name === 'string') || typeof headSha !== 'string') {
    throw new Error('the GitHub API answered with an unexpected shape');
  }
  return { labels, headSha };
}

function readClassification(file: string): Classification {
  const value = JSON.parse(readFileSync(file, 'utf8')) as Partial<Classification> | null;
  if (typeof value?.critical !== 'boolean' || !Array.isArray(value.matches)) {
    throw new Error('the classification is malformed');
  }
  return value as Classification;
}

/** The findings of all files; a missing or malformed one is an error, never "no finding". */
function readFindings(files: string[]): Finding[] {
  if (files.length === 0) throw new Error('no test-tamper result was given');
  const isFinding = (value: unknown): value is Finding => {
    const finding = value as Partial<Finding> | null;
    return [finding?.rule, finding?.path, finding?.detail].every(
      (text) => typeof text === 'string',
    );
  };
  const all = files.flatMap((file) => {
    const value = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> | null;
    return [value?.['hard'], value?.['needsOwner']].flatMap((list) => {
      if (!Array.isArray(list) || !list.every(isFinding)) {
        throw new Error('a test-tamper result is malformed');
      }
      return list;
    });
  });
  // The pull request and the merge are compared separately: most findings come twice.
  return [...new Map(all.map((f) => [JSON.stringify([f.rule, f.path, f.detail]), f])).values()];
}

function readEvent(): Event {
  const labels: unknown = JSON.parse(process.env['PR_LABELS'] ?? '');
  if (!Array.isArray(labels) || !labels.every((label) => typeof label === 'string')) {
    throw new Error('PR_LABELS is not a JSON array of strings');
  }
  return {
    action: process.env['EVENT_ACTION'] ?? '',
    label: process.env['EVENT_LABEL'] ?? '',
    labels,
    headSha: process.env['HEAD_SHA'] ?? '',
  };
}

try {
  const { critical, matches } = readClassification(process.argv[2] ?? '');
  const findings = readFindings(process.argv.slice(3));
  const event = readEvent();
  const needsApproval = critical || findings.length > 0;
  let refusal: string | undefined;
  if (needsApproval) {
    refusal = eventRefusal(event);
    if (refusal === undefined) {
      required('HEAD_SHA', /^[0-9a-f]{40}$/);
      refusal = liveRefusal(event, await fetchLive());
    }
  }
  const listed = <T>(items: T[], line: (item: T) => string): string[] => [
    ...items.slice(0, LISTED).map(line),
    ...(items.length > LISTED ? [`  ... and ${String(items.length - LISTED)} more`] : []),
  ];
  if (!needsApproval) {
    console.log(
      'promotion-guard: PASSED, no critical path is touched and there is no test-tamper finding',
    );
  } else if (refusal === undefined) {
    const what = critical ? 'critical change' : 'test-tamper findings';
    console.log(`promotion-guard: PASSED, ${what} approved by ${APPROVAL_LABEL}`);
  } else {
    console.error(
      [
        'promotion-guard: FAILED',
        ...(critical
          ? [
              'This change touches critical paths, so it cannot be promoted to main yet.',
              ...listed(matches, ({ path, pattern }) => `  - ${path} (${pattern})`),
            ]
          : []),
        ...(findings.length > 0
          ? [
              'This change has test-tamper findings that the owner has to accept:',
              ...listed(
                findings,
                ({ rule, path, detail }) =>
                  `  - ${rule} ${JSON.stringify(path)} ${JSON.stringify(detail)}`,
              ),
            ]
          : []),
        `Not approved: ${refusal}.`,
        `Only the repository owner may add the \`${APPROVAL_LABEL}\` label.`,
        'Add it after the last commit; if it is already there, remove it and add it again.',
      ].join('\n'),
    );
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`promotion-guard: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
