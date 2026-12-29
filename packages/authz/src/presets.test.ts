import { describe, expect, it } from 'vitest';
import { presetOffer, type Grant, type Preset } from './presets.ts';
import { exceedingGrants, type HeldGrant } from './reach.ts';

const read = (scope: Grant['scope']): Grant => ({ permission: 'a.b.read', scope });
const write: Grant = { permission: 'a.b.write', scope: 'own' };
const preset: Preset = { key: 'p', name: 'P', description: '', grants: [read('department')] };

describe('presetOffer', () => {
  it.each<[string, Grant[], Grant[], Grant[]]>([
    ['nothing where the role holds what is declared', [read('department')], [], []],
    ['what is missing', [], [read('department')], []],
    ['a wider scope', [read('team')], [read('department')], []],
    ['a narrower scope as a loss', [read('organization')], [], [read('organization')]],
    ['what is no longer declared', [read('department'), write], [], [write]],
  ])('says %s', (_, held, added, removed) => {
    expect(presetOffer(preset, held)).toEqual({ added, removed });
  });
});

describe('exceedingGrants', () => {
  /** A tree: root over north and south; team under north. */
  const contains = (ancestor: string, node: string) =>
    ancestor === 'root' ? node !== 'root' : ancestor === 'north' && node === 'team';
  const held = (scope: Grant['scope'], orgNodeId: string | null): HeldGrant => ({
    ...read(scope),
    orgNodeId,
  });
  const exceeds = (holding: HeldGrant[], wanted: Grant, target: string | null) =>
    exceedingGrants(holding, [wanted], target, contains).length > 0;

  it.each<[string, HeldGrant[], Grant, string | null, boolean]>([
    ['the same for the tenant', [held('team', null)], read('team'), null, false],
    ['narrower, on a node', [held('department', null)], read('own'), 'north', false],
    ['wider than held', [held('team', null)], read('department'), null, true],
    ['another permission', [held('organization', null)], write, null, true],
    ['nothing held', [], read('own'), 'north', true],
    ['below the held node', [held('team', 'north')], read('team'), 'team', false],
    ['the held node itself', [held('team', 'north')], read('team'), 'north', false],
    ['beside the held node', [held('team', 'north')], read('team'), 'south', true],
    ['above the held node', [held('team', 'north')], read('team'), 'root', true],
    ['the tenant from a node', [held('organization', 'root')], read('own'), null, true],
    [
      'any one of two that covers it',
      [held('own', null), held('organization', 'south')],
      read('organization'),
      'south',
      false,
    ],
    [
      'two that cover it only together',
      [held('own', null), held('organization', 'south')],
      read('organization'),
      'north',
      true,
    ],
  ])('judges %s', (_, holding, wanted, target, expected) => {
    expect(exceeds(holding, wanted, target)).toBe(expected);
  });
});
