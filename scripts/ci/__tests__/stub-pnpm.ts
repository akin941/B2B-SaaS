/**
 * A `pnpm` on PATH that answers from recorded JSON: no network in these tests. Each answer is a
 * file next to it; `calls` records the commands.
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

export interface Answers {
  config: unknown;
  licenses: unknown;
  licensesProd?: unknown;
  audit: unknown;
  auditStatus?: number;
  installStatus?: number;
  installOutput?: string;
  /** name@version -> licence that `pnpm view` answers; a missing name fails. */
  view?: Record<string, string>;
  /** name@version -> manifest fields that `pnpm view` answers; a missing name fails. */
  peers?: Record<string, unknown>;
  /** name@version that the registry answers not to have. */
  notFound?: string[];
  /** The SBOM `pnpm sbom --out` writes; undefined writes nothing. */
  sbom?: string;
}

const STUB = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const answers = JSON.parse(fs.readFileSync(path.join(__dirname, 'answers.json'), 'utf8'));
fs.appendFileSync(path.join(__dirname, 'calls'), args.join(' ') + '\\n');
const print = (value, status = 0) => {
  process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value));
  process.exitCode = status;
};
if (args[0] === 'config') print(answers.config);
else if (args[0] === 'licenses') {
  print(args.includes('--prod') ? (answers.licensesProd ?? {}) : answers.licenses);
} else if (args[0] === 'audit') print(answers.audit, answers.auditStatus ?? 0);
else if (args[0] === 'install') {
  print(answers.installOutput ?? '', answers.installStatus ?? 0);
} else if (args[0] === 'view' && args.includes('peerDependenciesMeta')) {
  const manifest = answers.peers?.[args[1]];
  print(manifest ?? '', manifest === undefined ? 1 : 0);
} else if (args[0] === 'view') {
  const license = answers.view?.[args[1]];
  if (answers.notFound?.includes(args[1])) {
    print({ error: { code: 'ERR_PNPM_PACKAGE_NOT_FOUND' } }, 1);
  } else if (license === undefined) print('', 1);
  else print(JSON.stringify(license));
}
else if (args[0] === 'sbom') {
  const out = args[args.indexOf('--out') + 1];
  if (answers.sbom !== undefined) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, answers.sbom);
  }
} else process.exitCode = 64;
`;

export function stubPnpm() {
  const dir = mkdtempSync(join(tmpdir(), 'pnpm-stub-'));
  writeFileSync(join(dir, 'pnpm'), STUB);
  chmodSync(join(dir, 'pnpm'), 0o755);
  return {
    path: `${dir}${delimiter}${process.env['PATH'] ?? ''}`,
    answer: (answers: Answers): void => {
      writeFileSync(join(dir, 'answers.json'), JSON.stringify(answers));
      writeFileSync(join(dir, 'calls'), '');
    },
    calls: (): string[] => readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter(Boolean),
    remove: (): void => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
