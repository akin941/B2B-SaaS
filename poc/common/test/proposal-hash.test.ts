// What a proposal is bound to: the expected value is computed here from the bytes themselves.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { proposalHash } from '../src/tools/proposals.ts';

const TENANT = '019cffff-0000-7000-8000-000000000001';
const TASK = '019cffff-0000-7000-8000-000000000002';
const args = { taskId: TASK, assigneeMembershipId: TENANT };
const version = { entity: 'task', id: TASK, version: 1 };
const versions = [version];
const bytes =
  `["${TENANT}","task.assign",1,{"assigneeMembershipId":"${TENANT}","taskId":"${TASK}"},` +
  `[{"entity":"task","id":"${TASK}","version":1}]]`;
const expected = createHash('sha256').update(bytes, 'utf8').digest('hex');

describe('the hash of a proposal', () => {
  it('is over tenant, tool, tool version, arguments and the versions of the records', () => {
    expect(proposalHash(TENANT, 'task.assign', 1, args, versions)).toBe(expected);
  });

  it.each<[string, Parameters<typeof proposalHash>]>([
    ['the tenant', [TASK, 'task.assign', 1, args, versions]],
    ['the tool', [TENANT, 'task.create', 1, args, versions]],
    ['the tool version', [TENANT, 'task.assign', 2, args, versions]],
    ['the arguments', [TENANT, 'task.assign', 1, { ...args, taskId: TENANT }, versions]],
    ['a record version', [TENANT, 'task.assign', 1, args, [{ ...version, version: 2 }]]],
    ['a record', [TENANT, 'task.assign', 1, args, [{ ...version, id: TENANT }]]],
    ['the list of records', [TENANT, 'task.assign', 1, args, []]],
  ])('changes with %s', (_, changed) => {
    expect(proposalHash(...changed)).not.toBe(expected);
  });
});
