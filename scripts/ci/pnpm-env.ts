/**
 * Which pnpm settings this repository allows: one definition for pnpm-workspace.yaml, .npmrc and
 * the environment. pnpm_config_* and npm_config_* variables override the file, so one of them can
 * switch a supply-chain setting off without any file changing. gate.sh runs this before every step.
 */
import { pathToFileURL } from 'node:url';

/** The only top-level keys pnpm-workspace.yaml may have; anything else is red. */
export const WORKSPACE_KEYS = [
  'packages',
  'saveExact',
  'engineStrict',
  'strictPeerDependencies',
  'verifyDepsBeforeRun',
  'minimumReleaseAge',
  'minimumReleaseAgeStrict',
  'strictDepBuilds',
  'allowBuilds',
  'blockExoticSubdeps',
  'trustPolicy',
  'overrides',
  'patchedDependencies',
];

/** Settings that weaken or bypass a gate. Not in the file (not listed above), not from elsewhere. */
export const DANGEROUS_KEYS = [
  'auditConfig',
  'auditLevel',
  'configDependencies',
  'dangerouslyAllowAllBuilds',
  'frozenLockfile',
  'globalPnpmfile',
  'ignoredBuiltDependencies',
  'ignorePnpmfile',
  'ignoreRegistryErrors',
  'lockfile',
  'minimumReleaseAgeExclude',
  'minimumReleaseAgeIgnoreMissingTime',
  'namedRegistries',
  'neverBuiltDependencies',
  'onlyBuiltDependencies',
  'pnpmfile',
  'pnprServer',
  'preferFrozenLockfile',
  'registries',
  'registry',
  'scriptShell',
  'strictSsl',
  'trustLockfile',
  'trustPolicyExclude',
  'trustPolicyIgnoreAfter',
  'verifyStoreIntegrity',
];

const normal = (key: string): string => key.replace(/[_-]/g, '').toLowerCase();

/** Variables that must not override anything: the dangerous ones and what the file pins. */
const GUARDED = new Set(
  [
    ...DANGEROUS_KEYS,
    'allowBuilds',
    'blockExoticSubdeps',
    'minimumReleaseAge',
    'minimumReleaseAgeStrict',
    'saveExact',
    'strictDepBuilds',
    'trustPolicy',
  ].map(normal),
);

/**
 * pnpm sets it to "false" for everything a script starts, so that value and "error" pass; any
 * other one lets `pnpm run` install, which rewrites the lockfile before it is judged.
 */
const VERIFY = normal('verifyDepsBeforeRun');

export function guardedVariables(env: NodeJS.ProcessEnv): string[] {
  return Object.keys(env).filter((name) => {
    const match = /^p?npm_config_(.+)$/i.exec(name);
    if (!match) return false;
    const key = (match[1] ?? '').toLowerCase();
    if (normal(key) === VERIFY) return !['false', 'error'].includes(env[name] ?? '');
    // A scoped registry is "@scope:registry".
    return GUARDED.has(normal(key)) || key.endsWith(':registry');
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const found = guardedVariables(process.env);
  if (found.length > 0) {
    // Names only: a value can hold a credential.
    console.error(
      `pnpm-env: unset these variables, they override the supply-chain settings: ${found.join(', ')}`,
    );
    process.exitCode = 1;
  }
}
