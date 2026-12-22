/**
 * pnpm_config_* and npm_config_* variables override pnpm-workspace.yaml, so one of them can switch
 * a supply-chain setting off without any file changing. gate.sh runs this before every step.
 */
import { pathToFileURL } from 'node:url';

/** Settings no environment variable may touch, without "_" and "-", in lower case. */
const GUARDED = new Set([
  'allowbuilds',
  'auditlevel',
  'blockexoticsubdeps',
  'dangerouslyallowallbuilds',
  'frozenlockfile',
  'globalpnpmfile',
  'ignorepnpmfile',
  'ignoreregistryerrors',
  'lockfile',
  'minimumreleaseage',
  'minimumreleaseageexclude',
  'minimumreleaseageignoremissingtime',
  'minimumreleaseagestrict',
  'neverbuiltdependencies',
  'onlybuiltdependencies',
  'pnpmfile',
  'preferfrozenlockfile',
  'registry',
  'saveexact',
  'strictdepbuilds',
  'strictssl',
  'trustlockfile',
  'trustpolicy',
  'trustpolicyexclude',
  'trustpolicyignoreafter',
  'verifystoreintegrity',
]);

export function guardedVariables(env: NodeJS.ProcessEnv): string[] {
  return Object.keys(env).filter((name) => {
    const match = /^p?npm_config_(.+)$/i.exec(name);
    if (!match) return false;
    const key = (match[1] ?? '').toLowerCase();
    // A scoped registry is "@scope:registry".
    return GUARDED.has(key.replace(/[_-]/g, '')) || key.endsWith(':registry');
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
