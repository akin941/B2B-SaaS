import { AppError, type ErrorCode } from '@aibos/contracts';
import { describe, expect, it } from 'vitest';
import { failureOf } from './errors.ts';

describe('a failure', () => {
  it('keeps a code of the list, with its parameters', () => {
    expect(failureOf(new AppError('CONFLICT', { field: 'code' }))).toEqual({
      code: 'CONFLICT',
      params: { field: 'code' },
    });
  });

  it.each(['TEAPOT', 'toString', '__proto__', ''])(
    'with the unlisted code %j is INTERNAL, without parameters',
    (code) => {
      const error = new AppError(code as ErrorCode, { field: 'canary' });
      expect(failureOf(error)).toEqual({ code: 'INTERNAL' });
    },
  );
});
