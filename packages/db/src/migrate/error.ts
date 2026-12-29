export type MigrationErrorKind =
  | 'invalid-file'
  | 'wrong-role'
  | 'edited'
  | 'missing'
  | 'out-of-order'
  | 'journal'
  | 'locked'
  | 'failed';

/**
 * Every refusal and failure of the runner. A message carries names, positions and SQLSTATE codes;
 * the server's own text, which can quote values, is included only when the caller asks for it.
 * `cause` is the driver's error and does hold that text: do not log it.
 */
export class MigrationError extends Error {
  override readonly name = 'MigrationError';
  readonly kind: MigrationErrorKind;

  constructor(kind: MigrationErrorKind, message: string, options?: ErrorOptions) {
    super(message, options);
    this.kind = kind;
  }
}
