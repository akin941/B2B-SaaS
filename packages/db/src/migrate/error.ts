export type MigrationErrorKind =
  'invalid-file' | 'wrong-role' | 'edited' | 'missing' | 'out-of-order' | 'journal' | 'failed';

/** Every refusal and failure of the runner. Messages carry names, never credentials or values. */
export class MigrationError extends Error {
  override readonly name = 'MigrationError';
  readonly kind: MigrationErrorKind;

  constructor(kind: MigrationErrorKind, message: string, options?: ErrorOptions) {
    super(message, options);
    this.kind = kind;
  }
}
