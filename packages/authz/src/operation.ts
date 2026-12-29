/** The shape of a command and of a query: the smallest one that `defineAction` can wrap (A3-01). */
import type { PermissionKey } from './permission.ts';
import { AppError, type TenantContext } from '@aibos/contracts';
import type { TenantTx } from '@aibos/db';
import type { z } from 'zod';

export interface Operation<I extends z.ZodType, O extends z.ZodType> {
  readonly id: string;
  readonly version: number;
  readonly permission: PermissionKey;
  readonly input: I;
  readonly output: O;
  /**
   * In the caller's transaction, which it neither opens nor ends; `ctx` is the context that the
   * transaction was opened with. The permission is the caller's to check.
   */
  readonly execute: (tx: TenantTx, ctx: TenantContext, input: z.input<I>) => Promise<z.output<O>>;
}

/** @throws AppError naming the fields that do not fit the schema, never their values */
export function parsedInput<I extends z.ZodType>(schema: I, input: unknown): z.output<I> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  const fields = [...new Set(parsed.error.issues.map(({ path }) => path.join('.') || 'input'))];
  throw new AppError('VALIDATION_FAILED', { fields: fields.join(',') });
}
