/**
 * Decides whether a change may be promoted to `main`.
 * argv[2]: file holding the JSON printed by classify-critical.
 *
 * A change that is not critical passes. A critical change passes only in the run that the
 * approval itself triggered (`labeled` with `owner-approved`), so that an approval never covers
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
  const event = readEvent();
  let refusal: string | undefined;
  if (critical) {
    refusal = eventRefusal(event);
    if (refusal === undefined) {
      required('HEAD_SHA', /^[0-9a-f]{40}$/);
      refusal = liveRefusal(event, await fetchLive());
    }
  }
  if (!critical) {
    console.log('promotion-guard: PASSED, no critical path is touched');
  } else if (refusal === undefined) {
    console.log(`promotion-guard: PASSED, critical change approved by ${APPROVAL_LABEL}`);
  } else {
    const rest = matches.length - LISTED;
    console.error(
      [
        'promotion-guard: FAILED',
        'This change touches critical paths, so it cannot be promoted to main yet.',
        ...matches.slice(0, LISTED).map(({ path, pattern }) => `  - ${path} (${pattern})`),
        ...(rest > 0 ? [`  ... and ${String(rest)} more`] : []),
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
