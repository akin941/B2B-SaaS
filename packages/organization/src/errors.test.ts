import { AppError, ORG_REASONS } from '@aibos/contracts';
import { describe, expect, it } from 'vitest';
import { ARCHIVING, asTreeError } from './errors.ts';

const fromDatabase = (code: string, constraint?: string) =>
  Object.assign(new Error('driver text'), { code, ...(constraint && { constraint }) });

describe('asTreeError', () => {
  it.each(['40001', '40P01'])('says that SQLSTATE %s is a changed version', (code) => {
    expect(asTreeError(fromDatabase(code))).toMatchObject({ code: 'VERSION_CONFLICT' });
  });

  it('says the same of a parent that is not what was read', () => {
    const error = asTreeError(fromDatabase('23503', 'org_node_parent_fkey'));
    expect(error).toMatchObject({ code: 'VERSION_CONFLICT', params: undefined });
  });

  it.each([
    ['23505', 'org_node_sibling_name_key', 'org.name_taken'],
    ['23514', 'org_node_rank_check', 'org.parent_rank'],
    ['23514', 'org_node_root_check', 'org.parent_rank'],
    ['23514', 'org_node_name_check', 'org.name'],
    ['23514', 'org_node_legal_entity_check', 'org.legal_entity_only'],
  ])('maps %s of %s to %s', (code, constraint, reason) => {
    expect(asTreeError(fromDatabase(code, constraint))).toMatchObject({
      code: 'VALIDATION_FAILED',
      params: { reason },
    });
    expect(ORG_REASONS).toContain(reason);
  });

  it.each([
    ['org_node_parent_active_fkey', 'org.parent_archived', 'org.has_active_children'],
    ['membership_home_node_active_fkey', 'org.home_node_archived', 'org.has_active_members'],
  ])('says of %s what the command was doing', (constraint, placing, archiving) => {
    const error = fromDatabase('23503', constraint);
    expect(asTreeError(error)).toMatchObject({ params: { reason: placing } });
    expect(asTreeError(error, ARCHIVING)).toMatchObject({ params: { reason: archiving } });
  });

  it.each([
    fromDatabase('23505', 'audit_event_pkey'),
    fromDatabase('23514', 'constraint'),
    fromDatabase('42501'),
    fromDatabase('08006', 'org_node_rank_check'),
    new AppError('NOT_FOUND'),
    new Error('no code'),
  ])('leaves %s as it is', (error) => {
    expect(asTreeError(error)).toBe(error);
  });
});
