/** What the services of this package turn the errors of the database into. */
import { AppError } from '@aibos/contracts';

const codeOf = (error: unknown) => (error as { code?: unknown } | null | undefined)?.code;

export const isUniqueViolation = (error: unknown): boolean => codeOf(error) === '23505';
/** The name of the foreign key that found no row, or undefined for any other error. */
export function brokenReference(error: unknown): unknown {
  if (codeOf(error) !== '23503') return undefined;
  return (error as { constraint?: unknown }).constraint;
}

/** Names the field, never its value. */
export const invalid = (field: string): AppError => new AppError('VALIDATION_FAILED', { field });
