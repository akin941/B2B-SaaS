/** The one function that makes a log line: the closed set, what it replaces and what it caps. */
import { Secret } from '@aibos/config';
import { newId } from '@aibos/contracts';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { errorFields, logLine, logRecord, MAX_RECORD_BYTES, SECRET_PATTERNS } from './logging.ts';

const record = (entry: Record<string, unknown>) =>
  logRecord({ event: 'test', ...entry }, new Date(0));
const bare = { time: '1970-01-01T00:00:00.000Z', level: 'info', event: 'test' };

const random = (length: number) =>
  randomBytes(length).toString('base64url').replaceAll(/[-_]/g, 'x').slice(0, length);
/** One value per shape, made now: none is written down. */
const SECRETS: Readonly<Record<string, string>> = Object.fromEntries([
  ['aibos-private-key', ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ')],
  ['aibos-anthropic-key', `sk-ant-${random(32)}`],
  ['aibos-openai-key', `sk-proj-${random(32)}`],
  ['aibos-openrouter-key', `sk-or-${random(32)}`],
  ['aibos-github-token', `ghp_${random(36)}`],
  ['aibos-aws-access-key', `AKIA${randomBytes(8).toString('hex').toUpperCase()}`],
  ['aibos-google-key', `AIza${random(35)}`],
  ['aibos-slack-token', `xoxb-${random(20)}`],
  ['aibos-stripe-key', `sk_live_${random(24)}`],
  ['aibos-npm-token', `npm_${random(36)}`],
  ['aibos-cloudflare-prefixed-token', `cfut_${random(44)}`],
  ['aibos-url-password', `postgres://app:${random(16)}@db.invalid/x`],
  ['aibos-jwt', ['eyJ', 'eyJ', ''].map((start) => `${start}${random(16)}`).join('.')],
]);

describe('the closed set of fields', () => {
  it('keeps every field it knows', () => {
    const id = newId();
    const fields = {
      ...{ requestId: id, route: '/api/v1/things/:id', method: 'GET', status: 200 },
      ...{ durationMs: 3, tenantId: id, actorType: 'human', actorId: id, code: 'FORBIDDEN' },
      ...{ sqlstate: '23505', jobId: id, eventId: id, error: 'TypeError' },
      ...{ at: ['file:///app/a.ts:1'], port: 'policy', check: 'role', fields: ['a.<key>'] },
      ...{ count: 2, queue: 'dead_letter', reason: 'handler-failed' },
    };
    expect(record({ ...fields, level: 'warn' })).toEqual({ ...bare, level: 'warn', ...fields });
    expect(record({ actorType: 'system', actorId: 'tenant-provisioning' })).toMatchObject({
      actorId: 'tenant-provisioning',
    });
  });

  it('gives a failure its level where the caller names none', () => {
    expect(record({ event: 'request-failed' })).toMatchObject({ level: 'error' });
    expect(record({ event: 'not-ready' })).toMatchObject({ level: 'warn' });
    expect(record({ event: 'job-dead-lettered' })).toMatchObject({ level: 'error' });
    expect(record({ event: 'job-failed' })).toMatchObject({ level: 'warn' });
    expect(record({ event: 'not-ready', level: 'error' })).toMatchObject({ level: 'error' });
  });

  it('drops what it does not know, and counts it', () => {
    const dropped = { body: { a: 1 }, headers: {}, url: '/x?y=1', message: 'm', detail: 'd' };
    expect(record({ ...dropped, constructor: 'x', status: 200 })).toEqual({
      ...bare,
      status: 200,
      dropped: 6,
    });
    expect(record({ route: undefined })).toEqual(bare);
  });

  it.each<[string, unknown]>([
    ['route', '/things?name=someone'],
    ['route', 'a route with words'],
    ['requestId', 'not-an-id'],
    ['actorId', 'someone@example.test'],
    ['method', 'get me everything'],
    ['status', '200'],
    ['code', 'duplicate key value (name)=(x)'],
    ['error', { message: 'm' }],
    ['at', ['some text']],
    ['fields', ['a b']],
    ['count', -1],
    ['queue', 'someone@example.test'],
    ['queue', 'Dead letter'],
    ['queue', 'q'.repeat(101)],
    ['reason', 'it was not there'],
    ['reason', { reason: 'x' }],
    ['event', 'Some words'],
  ])('drops a known field that holds something else: %s = %j', (field, value) => {
    const result = record({ [field]: value });
    expect(result[field]).toBeUndefined();
    expect(result['dropped']).toBe(1);
  });

  it('takes apart an error that is handed over whole', () => {
    const error = Object.assign(new Error('secret words'), {
      ...{ code: '23505', severity: 'ERROR', detail: 'Key (name)=(someone)', where: 'w' },
      ...{ hint: 'h', parameters: ['p'] },
    });
    const result = record({ error });
    expect(result).toMatchObject({ error: 'Error', code: '23505', sqlstate: '23505' });
    expect(JSON.stringify(result)).not.toMatch(/secret words|someone|"w"|"h"|"p"/);
  });
});

describe('errorFields', () => {
  it('gives the file and line of each frame, and nothing of the message', () => {
    const { at, error } = errorFields(new TypeError('at /made/up:1:1\n    at /made/up:2:2'));
    expect(error).toBe('TypeError');
    expect((at as string[])[0]).toMatch(/logging\.test\.ts:\d+$/);
    expect(JSON.stringify(at)).not.toContain('made/up');
  });

  it('finds the SQLSTATE of the cause, and takes no code of Node for one', () => {
    const cause = Object.assign(new Error(), { code: '57014', severity: 'ERROR' });
    expect(errorFields(new Error('aborted', { cause }))).toMatchObject({ sqlstate: '57014' });
    const node = Object.assign(new Error(), { code: 'EPIPE' });
    expect(errorFields(node)).toMatchObject({ code: 'EPIPE', sqlstate: undefined });
  });

  it('never throws, and keeps what it can read of a hostile error', () => {
    const hostile = (property: string) =>
      Object.defineProperty(Object.assign(new TypeError('m'), { code: 'EPIPE' }), property, {
        get: () => {
          throw new Error('hostile');
        },
      });
    for (const property of ['name', 'code', 'message', 'stack', 'cause', 'severity']) {
      const error = hostile(property);
      expect(() => errorFields(error), property).not.toThrow();
      const line = logLine({ event: 'test', error });
      expect(line, property).toContain('"event":"test"');
    }
    expect(errorFields(hostile('stack'))).toMatchObject({ error: 'TypeError', code: 'EPIPE' });
    const proxy = new Proxy(new Error(), {
      getPrototypeOf: () => {
        throw new Error('hostile');
      },
    });
    expect(errorFields(proxy)).toEqual({ error: 'object' });
  });

  it.each([undefined, null, 'thrown text', 7])('says only the type of %j', (thrown) => {
    expect(errorFields(thrown)).toEqual({ error: typeof thrown });
  });
});

describe('a value that looks like a secret', () => {
  it('has a pattern for every shape, and each is made for the test', () => {
    expect(Object.keys(SECRETS)).toEqual(Object.keys(SECRET_PATTERNS));
  });

  it.each(Object.entries(SECRETS))('is replaced: %s', (rule, secret) => {
    expect(SECRET_PATTERNS[rule]?.test(secret)).toBe(true);
    const fields = { error: secret, code: secret, route: secret, requestId: secret };
    const result = record({ ...fields, fields: [secret], at: [`/app/${secret}:1`] });
    expect(result).toMatchObject({ error: '[redacted]', requestId: '[redacted]' });
    expect(result['fields']).toEqual(['[redacted]']);
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('is replaced where it is a Secret, and dropped where the field is not known', () => {
    const secret = new Secret(random(20));
    expect(record({ actorId: secret, password: secret })).toEqual({
      ...bare,
      actorId: '[redacted]',
      dropped: 1,
    });
  });

  // The rules of the secret scan are the source; these are copies.
  it('has the patterns of the secret scan', () => {
    const file = resolve(import.meta.dirname, '../../../scripts/ci/secret-rules.toml');
    const rules = readFileSync(file, 'utf8')
      .split('[[rules]]')
      .slice(1)
      .map((block) => ({
        id: /^id = "([^"]+)"/m.exec(block)?.[1] ?? '',
        regex: /^regex = '''(.*)'''$/m.exec(block)?.[1] ?? '',
      }));
    // These need the name that stands beside the value; a log field has none of the caller's.
    const needsName = [
      ...['aibos-cloudflare-token', 'aibos-hetzner-token', 'aibos-assigned-quoted'],
      ...['aibos-assigned-env', 'aibos-assigned-yaml', 'aibos-password-quoted'],
      ...['aibos-password-env', 'aibos-password-yaml', 'aibos-sql-password'],
      'aibos-authorization-header',
    ];
    const byShape = rules.filter(({ id }) => !needsName.includes(id));
    expect(byShape.map(({ id }) => id).sort()).toEqual(Object.keys(SECRET_PATTERNS).sort());
    for (const { id, regex } of byShape) {
      // A slash is escaped in a regular expression literal, and `[` need not be in a class.
      const source = SECRET_PATTERNS[id]?.source.replaceAll('\\/', '/').replaceAll('$[{', '$\\[{');
      expect(source, id).toBe(regex.replaceAll('\\/', '/'));
    }
  });
});

describe('the size of a line', () => {
  it(`is at most ${String(MAX_RECORD_BYTES)} bytes, and a capped one says so`, () => {
    // Each value has the form of its field; together they are too much.
    const at = Array.from({ length: 8 }, () => `/${'ü'.repeat(240)}:1`);
    const fields = Array.from({ length: 5 }, () => 'f'.repeat(100));
    const id = '01890000-0000-7000-8000-000000000000';
    const small = { requestId: id, tenantId: id, route: 'sample.thing.read', code: 'FORBIDDEN' };
    expect(record({ at, fields, ...small })).toEqual({ ...bare, ...small, truncated: true });
    const line = logLine({ event: 'test', at, fields });
    expect(Buffer.byteLength(line)).toBeLessThan(MAX_RECORD_BYTES);
    // Below the cap nothing is cut.
    expect(record({ at })).toEqual({ ...bare, at });
  });
});

describe('logLine', () => {
  it('never throws, and says that it could not', () => {
    const broken = {
      event: 'test',
      get status(): number {
        throw new Error('no');
      },
    };
    expect(logLine(broken)).toBe('{"event":"log-failed"}\n');
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    expect(logLine({ event: 'test', body: circular, count: 1n })).toContain('"dropped":2');
  });

  it('is one line of JSON', () => {
    const line = logLine({ event: 'test', error: new Error('a\nb') });
    expect(line.indexOf('\n')).toBe(line.length - 1);
    expect(JSON.parse(line)).toMatchObject({ event: 'test', error: 'Error' });
  });
});
