import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { format, inspect } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ConfigError, loadConfig, Secret, secret } from './index.ts';

const directory = mkdtempSync(join(tmpdir(), 'config-'));
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

const value = randomBytes(12).toString('hex');
let files = 0;
function file(content: string, mode = 0o644): string {
  const path = join(directory, String(files++));
  writeFileSync(path, content);
  // Whatever the umask is.
  chmodSync(path, mode);
  return path;
}

const schema = z.object({
  HOST: z.string(),
  PORT: z.coerce.number().int().positive(),
  LEVEL: z.enum(['info', 'debug']).default('info'),
  TOKEN: secret(),
});
const good = () => ({ HOST: 'localhost', PORT: '5432', TOKEN_FILE: file(`${value}\n`) });

function problems(env: Record<string, string | undefined>): string[] {
  try {
    loadConfig(schema, env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // Whatever is wrong, no value that was given is repeated.
    for (const given of [...Object.values(env), value]) {
      if (given !== undefined && given !== '') expect(inspect(error)).not.toContain(given);
    }
    for (const { name } of error.problems) expect(error.message).toContain(name);
    return error.problems.map(({ name, problem }) => `${name} ${problem}`);
  }
  return [];
}

describe('loadConfig', () => {
  it('returns the typed values and the content of the secret file', () => {
    const config = loadConfig(schema, { ...good(), UNRELATED: 'x' });
    expect(config).toMatchObject({ HOST: 'localhost', PORT: 5432, LEVEL: 'info' });
    expect(config).not.toHaveProperty('UNRELATED');
    expect(config.TOKEN.reveal()).toBe(value);
    expect(Object.isFrozen(config)).toBe(true);
  });

  it.each<[string, () => Record<string, string | undefined>, string]>([
    ['a missing variable', () => ({ HOST: undefined }), 'HOST is missing'],
    ['an empty variable', () => ({ HOST: '' }), 'HOST is missing'],
    ['an invalid variable', () => ({ PORT: 'eighty' }), 'PORT is not valid'],
    ['a value outside the list', () => ({ LEVEL: 'loud-value' }), 'LEVEL is not valid'],
    ['a placeholder', () => ({ HOST: '<your host>' }), 'HOST is a placeholder'],
    ['no secret file named', () => ({ TOKEN_FILE: undefined }), 'TOKEN_FILE is missing'],
    [
      'a missing secret file',
      () => ({ TOKEN_FILE: join(directory, 'gone') }),
      'TOKEN_FILE names a file that cannot be read',
    ],
    [
      'a directory',
      () => ({ TOKEN_FILE: directory }),
      'TOKEN_FILE names a file that cannot be read',
    ],
    ...[0o666, 0o664, 0o602].map((mode): [string, () => Record<string, string>, string] => [
      `a file of mode ${mode.toString(8)}`,
      () => ({ TOKEN_FILE: file(value, mode) }),
      'TOKEN_FILE names a file that others than its owner can write',
    ]),
    ['an empty file', () => ({ TOKEN_FILE: file('') }), 'TOKEN_FILE names an empty file'],
    ['a blank file', () => ({ TOKEN_FILE: file(' \n\n') }), 'TOKEN_FILE names an empty file'],
    [
      'a placeholder in the file',
      () => ({ TOKEN_FILE: file('ChangeMe\n') }),
      'TOKEN_FILE names a file with a placeholder',
    ],
    [
      'another placeholder in the file',
      () => ({ TOKEN_FILE: file('<token>') }),
      'TOKEN_FILE names a file with a placeholder',
    ],
    [
      'a plain value for a secret, also beside the file',
      () => ({ TOKEN: value }),
      'TOKEN must not be set: a secret comes from the file named by TOKEN_FILE',
    ],
  ])('refuses %s', (_, change, expected) => {
    expect(problems({ ...good(), ...change() })).toEqual([expected]);
  });

  it('names all problems at once', () => {
    expect(problems({ PORT: '-5432' })).toEqual([
      'TOKEN_FILE is missing',
      'HOST is missing',
      'PORT is not valid',
    ]);
  });

  it('does not take the word inside a longer value for a placeholder', () => {
    expect(problems({ ...good(), HOST: 'changeme.internal' })).toEqual([]);
  });

  it('refuses a schema in which a secret may be absent', () => {
    for (const field of [secret().optional(), secret().nullable().default(null)]) {
      expect(() => loadConfig(z.object({ TOKEN: field }), {})).toThrow(
        'TOKEN: a secret is always required',
      );
    }
  });
});

describe('Secret', () => {
  const hidden = new Secret(value);

  it('is [secret] wherever it is printed', () => {
    expect(JSON.stringify({ hidden })).toBe('{"hidden":"[secret]"}');
    expect(`is ${hidden as unknown as string}`).toBe('is [secret]');
    expect(inspect(hidden)).toBe('[secret]');
    expect(inspect({ deep: [{ hidden }] }, { depth: 9 })).toContain('[secret]');
    expect(format('%s %o %j', hidden, hidden, hidden)).toBe('[secret] [secret] "[secret]"');
  });

  it('shows the value in no other way than reveal()', () => {
    expect(hidden.reveal()).toBe(value);
    const seen = [
      inspect(hidden, { showHidden: true, customInspect: false }),
      JSON.stringify(Object.getOwnPropertyDescriptors(hidden)),
      JSON.stringify(structuredClone(hidden)),
      String(Object.entries(hidden)),
    ];
    for (const text of seen) expect(text).not.toContain(value);
  });
});
