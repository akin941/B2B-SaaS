/** The exact public surface: a new way to the database must be added here on purpose. */
import { resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import * as bootstrap from '../src/bootstrap/index.ts';
import * as main from '../src/index.ts';

const file = (path: string) => resolve(import.meta.dirname, '../src', path);
const entries = { main: file('index.ts'), bootstrap: file('bootstrap/index.ts') };
const program = ts.createProgram(Object.values(entries), {
  allowImportingTsExtensions: true,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  noEmit: true,
  skipLibCheck: true,
});

/** Types included, which a look at the module at run time would miss. */
function exportsOf(entry: string): string[] {
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(entry);
  const symbol = source && checker.getSymbolAtLocation(source);
  if (!symbol) throw new Error(`cannot read ${entry}`);
  return checker
    .getExportsOfModule(symbol)
    .map(({ name }) => name)
    .sort();
}

const ERRORS = [
  'NestedTenantTxError',
  'TenantContextError',
  'TenantTxAbortedError',
  'TenantTxClosedError',
  'TenantTxOutcomeUnknownError',
  'TenantTxRefusedError',
];

describe('the exports', () => {
  it('of @aibos/db: two types, the errors and one check, nothing that opens a connection', () => {
    const values = [...ERRORS, 'isOpenedWith'];
    expect(exportsOf(entries.main)).toEqual(['Db', ...values, 'TenantTx'].sort());
    expect(Object.keys(main).sort()).toEqual(values.sort());
    // Beside the errors, the one check: it answers yes or no and hands out nothing.
    const { isOpenedWith, ...errors } = main;
    expect(isOpenedWith).toBeInstanceOf(Function);
    for (const value of Object.values(errors)) {
      expect(Object.create(value.prototype)).toBeInstanceOf(Error);
    }
  });

  it('of @aibos/db/bootstrap', () => {
    const values = [
      ...['AllowedRoleSettingsError', 'DbCheckError', 'DbConfigError', 'RuntimeRoleError'],
      'POOL_WAIT_MS',
      ...['assertRuntimeRole', 'createAuthDb', 'createDb', 'createQueueDatabase'],
      ...['issueTenantContext', 'longestAttemptMs', 'readStoredCatalogue'],
    ];
    const types = [
      ...['DbCheck', 'DbConfig', 'RoleCheckClient', 'RoleViolation', 'RoleViolationProperty'],
      ...['AttemptLimits', 'StoredCatalogue'],
      ...['AuthDb', 'AuthTx', 'QueueDatabase', 'QueueDatabaseConfig', 'TenantContextInput'],
    ];
    expect(exportsOf(entries.bootstrap)).toEqual([...values, ...types].sort());
    expect(Object.keys(bootstrap).sort()).toEqual(values.sort());
  });
});
