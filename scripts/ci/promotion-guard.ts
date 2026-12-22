/**
 * Decides whether a change may be promoted to `main`.
 * argv[2]: file holding the JSON printed by classify-critical.
 * PR_LABELS: JSON array of the pull request's label names.
 * Passes if the change is not critical, or carries exactly the label `owner-approved`.
 */
import { readFileSync } from 'node:fs';

const APPROVAL_LABEL = 'owner-approved';
const LISTED = 20;

interface Classification {
  critical: boolean;
  matches: { path: string; pattern: string }[];
}

function readClassification(file: string): Classification {
  const value = JSON.parse(readFileSync(file, 'utf8')) as Partial<Classification> | null;
  if (typeof value?.critical !== 'boolean' || !Array.isArray(value.matches)) {
    throw new Error('the classification is malformed');
  }
  return value as Classification;
}

function readLabels(json: string | undefined): string[] {
  const value: unknown = JSON.parse(json ?? '');
  if (!Array.isArray(value) || !value.every((label) => typeof label === 'string')) {
    throw new Error('PR_LABELS is not a JSON array of strings');
  }
  return value;
}

try {
  const { critical, matches } = readClassification(process.argv[2] ?? '');
  const labels = readLabels(process.env['PR_LABELS']);
  if (!critical) {
    console.log('promotion-guard: PASSED, no critical path is touched');
  } else if (labels.includes(APPROVAL_LABEL)) {
    console.log(`promotion-guard: PASSED, critical change carries the label ${APPROVAL_LABEL}`);
  } else {
    const rest = matches.length - LISTED;
    console.error(
      [
        'promotion-guard: FAILED',
        'This change touches critical paths, so it cannot be promoted to main yet.',
        ...matches.slice(0, LISTED).map(({ path, pattern }) => `  - ${path} (${pattern})`),
        ...(rest > 0 ? [`  ... and ${String(rest)} more`] : []),
        `Only the repository owner may add the \`${APPROVAL_LABEL}\` label.`,
      ].join('\n'),
    );
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`promotion-guard: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
