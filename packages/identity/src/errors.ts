/** What the services of this package turn the errors of the database into. */
import { AppError } from '@aibos/contracts';

const codeOf = (error: unknown) => (error as { code?: unknown } | null | undefined)?.code;

export const isUniqueViolation = (error: unknown): boolean => codeOf(error) === '23505';
export const isForeignKeyViolation = (error: unknown): boolean => codeOf(error) === '23503';

/** Names the field, never its value. */
export const invalid = (field: string): AppError => new AppError('VALIDATION_FAILED', { field });
