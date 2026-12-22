import { resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { masterKeyFromText } from '@mythori/data/keys/index.ts';
import { describe, expect, test, vi } from 'vitest';
import {
  MAX_LAUNCH_LINE_LENGTH,
  parseLaunchLine,
  readLaunchLine,
} from '../../src/tools/launch-line.ts';
import type { LaunchLine } from '../../src/types/launch.ts';

const TOKEN = '0123456789abcdef'.repeat(4);
const WINDOW_ORIGIN = 'http://tauri.localhost';
const MASTER_KEY = '5be0c93a174f6d28e1b7a04c9f3d58e2a6c10b7f493e8d25c0a71f6b3e9d4c82';
// Full paths of the system the test runs on, so the rows hold on Windows and on Linux.
const SERVICE_FOLDER = resolve('service');
const PROGRAM_FOLDER = resolve('program');
const LAUNCH = {
  token: TOKEN,
  windowOrigin: WINDOW_ORIGIN,
  masterKey: MASTER_KEY,
  serviceFolder: SERVICE_FOLDER,
  programFolder: PROGRAM_FOLDER,
};
const LINE = JSON.stringify(LAUNCH);
const NO_MASTER_KEY = 'the launch line holds no master key of 64 hexadecimal characters';
const NO_SERVICE_FOLDER = 'the launch line holds no service folder';
const NO_PROGRAM_FOLDER = 'the launch line holds no program folder';

// A folder that is not given is left out of the line: JSON.stringify drops a field of undefined.
const BAD_FOLDERS: ReadonlyArray<[string, unknown]> = [
  ['is missing', undefined],
  ['is null', null],
  ['is a number', 42],
  ['is an object', { path: resolve('folder') }],
  ['is an empty string', ''],
  ['holds a null character', resolve('fol\0der')],
];

const TEN_MEGABYTES = 10 * 1024 * 1024;
const QUICK_REFUSAL_MS = 1000;
const LONG_MASTER_KEY_CHARACTERS = 60_000;

/** Writes each chunk on a turn of its own, so the reader gets it as a chunk of its own. */
async function feed(input: PassThrough, chunks: ReadonlyArray<string | Buffer>): Promise<void> {
  for (const chunk of chunks) {
    input.write(chunk);
    await nextTurn();
  }
}

function errorOf(action: () => unknown): Error {
  try {
    action();
  } catch (error) {
    return error as Error;
  }
  throw new Error('the action did not throw');
}

// A key object has no own properties, so toEqual would take any two keys for one: the other
// fields are compared with toEqual, the key with its own equals.
function expectLaunchOf(launch: LaunchLine, masterKeyText: string = MASTER_KEY): void {
  const { masterKey, ...rest } = launch;
  expect(rest).toEqual({
    token: TOKEN,
    windowOrigin: WINDOW_ORIGIN,
    serviceFolder: SERVICE_FOLDER,
    programFolder: PROGRAM_FOLDER,
  });
  expect(masterKey.equals(masterKeyFromText(masterKeyText))).toBe(true);
}

describe('readLaunchLine', () => {
  test('reads a whole line, then stops listening and pauses the stream', async () => {
    const input = new PassThrough();
    const reading = readLaunchLine(input);
    await feed(input, [`${LINE}\n`]);
    expectLaunchOf(await reading);
    expect(input.listenerCount('data')).toBe(0);
    expect(input.listenerCount('end')).toBe(0);
    expect(input.isPaused()).toBe(true);
  });

  test('joins a line split over chunks', async () => {
    const input = new PassThrough();
    const reading = readLaunchLine(input);
    await feed(input, [LINE.slice(0, 10), LINE.slice(10, 40), `${LINE.slice(40)}\n`]);
    expectLaunchOf(await reading);
  });

  test('leaves the text that came after the newline in the same chunk for the next reader', async () => {
    const input = new PassThrough();
    const reading = readLaunchLine(input);
    await feed(input, [`${LINE}\nnot a launch line\n`]);
    expectLaunchOf(await reading);
    expect(input.isPaused()).toBe(true);
    expect(input.read()).toBe('not a launch line\n');
  });

  test('reads a line that ends with a carriage return and a newline', async () => {
    const input = new PassThrough();
    const reading = readLaunchLine(input);
    await feed(input, [`${LINE}\r\n`]);
    expectLaunchOf(await reading);
  });

  test('counts a multi-byte character split over chunks as one character', async () => {
    // The line is exactly as long as the limit allows, so a split character read as two
    // replacement characters would push it over and the line would be refused.
    const euro = Buffer.from('€');
    // The whole line but its closing brace, then a field of one more text.
    const head = `${LINE.slice(0, -1)},"note":"`;
    const tail = '"}';
    const padding = 'x'.repeat(MAX_LAUNCH_LINE_LENGTH - head.length - 1 - tail.length);
    const input = new PassThrough();
    const reading = readLaunchLine(input);
    await feed(input, [
      `${head}${padding}`,
      euro.subarray(0, 1),
      Buffer.concat([euro.subarray(1), Buffer.from(`${tail}\n`)]),
    ]);
    expectLaunchOf(await reading);
  });

  test('refuses a stream that ends before a newline', async () => {
    const input = new PassThrough();
    const reading = readLaunchLine(input);
    await feed(input, [LINE]);
    input.end();
    await expect(reading).rejects.toThrow('standard input ended before the launch line');
  });

  test('refuses a stream that ends with nothing', async () => {
    const input = new PassThrough();
    const reading = readLaunchLine(input);
    input.end();
    await expect(reading).rejects.toThrow('standard input ended before the launch line');
  });

  test('refuses 10 MB without a newline in under a second', async () => {
    const input = new PassThrough();
    const startedAt = performance.now();
    // The refusal comes while the text is still being written, so it is awaited from the start.
    const refusal = expect(readLaunchLine(input)).rejects.toThrow(
      `the launch line is longer than ${MAX_LAUNCH_LINE_LENGTH} characters`,
    );
    await feed(input, ['a'.repeat(TEN_MEGABYTES)]);
    await refusal;
    expect(performance.now() - startedAt).toBeLessThan(QUICK_REFUSAL_MS);
  });
});

describe('the hand-over of readLaunchLine', () => {
  test('comes once, before the promise goes on, on a paused stream with no listener left', async () => {
    const input = new PassThrough();
    const order: string[] = [];
    const seen: unknown[] = [];
    const reading = readLaunchLine(input, () => {
      order.push('the hand-over');
      seen.push({
        isPaused: input.isPaused(),
        data: input.listenerCount('data'),
        end: input.listenerCount('end'),
        error: input.listenerCount('error'),
      });
    }).then((launch) => {
      order.push('the continuation');
      return launch;
    });
    await feed(input, [`${LINE}\n`]);
    expectLaunchOf(await reading);
    expect(order).toEqual(['the hand-over', 'the continuation']);
    expect(seen).toEqual([{ isPaused: true, data: 0, end: 0, error: 0 }]);
  });

  test('gives a reader attached there the text that came after the newline', async () => {
    const input = new PassThrough();
    const texts: string[] = [];
    const reading = readLaunchLine(input, () => {
      input.on('data', (text: string) => texts.push(text));
      input.resume();
    });
    await feed(input, [`${LINE}\nnot a launch line\n`]);
    expectLaunchOf(await reading);
    expect(texts).toEqual(['not a launch line\n']);
  });

  test.each<[string, (input: PassThrough) => void, string]>([
    [
      'a line that does not parse',
      (input) => input.write('not a launch line\n'),
      'the launch line is not JSON',
    ],
    [
      'a line too long',
      (input) => input.write('a'.repeat(MAX_LAUNCH_LINE_LENGTH + 1)),
      `the launch line is longer than ${MAX_LAUNCH_LINE_LENGTH} characters`,
    ],
    [
      'an input that ends before a newline',
      (input) => input.end(LINE),
      'standard input ended before the launch line',
    ],
    [
      'an input that fails',
      (input) => input.destroy(new Error('the pipe broke')),
      'the pipe broke',
    ],
  ])('does not come for %s', async (_name, act, message) => {
    const input = new PassThrough();
    const handOver = vi.fn();
    const refusal = expect(readLaunchLine(input, handOver)).rejects.toThrow(message);
    act(input);
    await refusal;
    expect(handOver).not.toHaveBeenCalled();
  });
});

describe('parseLaunchLine', () => {
  test('says the text is not JSON without quoting any of it', () => {
    const secret = 'k3y-7q9z';
    const error = errorOf(() => parseLaunchLine(secret));
    expect(error.message).toBe('the launch line is not JSON');
    expect(error.stack).not.toContain(secret);
    expect(error.cause).toBeUndefined();
  });

  test.each([
    ['an array', '[]'],
    ['null', 'null'],
    ['a string', '"text"'],
    ['a number', '42'],
  ])('refuses %s', (_name, text) => {
    expect(() => parseLaunchLine(text)).toThrow('the launch line is not a JSON object');
  });

  test.each([
    ['no token', { windowOrigin: WINDOW_ORIGIN }],
    ['a token of 63 characters', { ...LAUNCH, token: TOKEN.slice(1) }],
    ['a token of 65 characters', { ...LAUNCH, token: `${TOKEN}0` }],
    ['a token in upper case', { ...LAUNCH, token: TOKEN.toUpperCase() }],
    [
      'a token with a character that is not hexadecimal',
      { ...LAUNCH, token: `g${TOKEN.slice(1)}` },
    ],
  ])('refuses %s', (_name, fields) => {
    expect(() => parseLaunchLine(JSON.stringify(fields))).toThrow(
      'the launch line holds no token of 64 lower-case hexadecimal characters',
    );
  });

  test.each([
    ['no window origin', { token: TOKEN }],
    ['a window origin that is not a URL', { ...LAUNCH, windowOrigin: 'tauri.localhost' }],
    ['a window origin with a path', { ...LAUNCH, windowOrigin: `${WINDOW_ORIGIN}/index.html` }],
    ['a window origin with a trailing slash', { ...LAUNCH, windowOrigin: `${WINDOW_ORIGIN}/` }],
  ])('refuses %s', (_name, fields) => {
    expect(() => parseLaunchLine(JSON.stringify(fields))).toThrow(
      'the launch line holds no window origin',
    );
  });

  test.each([
    ['64 lower-case characters', MASTER_KEY],
    ['64 upper-case characters', MASTER_KEY.toUpperCase()],
    [
      '64 characters of mixed case',
      `${MASTER_KEY.slice(0, 32).toUpperCase()}${MASTER_KEY.slice(32)}`,
    ],
  ])('takes a master key of %s', (_name, masterKey) => {
    const launch = parseLaunchLine(JSON.stringify({ ...LAUNCH, masterKey }));
    expectLaunchOf(launch, masterKey);
  });

  test.each([
    ['no master key', { token: TOKEN, windowOrigin: WINDOW_ORIGIN }],
    ['a master key of null', { ...LAUNCH, masterKey: null }],
    ['a master key that is a number', { ...LAUNCH, masterKey: 42 }],
    ['a master key that is a boolean', { ...LAUNCH, masterKey: true }],
    ['a master key that is an array', { ...LAUNCH, masterKey: [MASTER_KEY] }],
    ['a master key that is an object', { ...LAUNCH, masterKey: { text: MASTER_KEY } }],
    ['an empty master key', { ...LAUNCH, masterKey: '' }],
    ['a master key of 63 characters', { ...LAUNCH, masterKey: MASTER_KEY.slice(1) }],
    ['a master key of 65 characters', { ...LAUNCH, masterKey: `${MASTER_KEY}0` }],
    [
      'a master key with a character that is not hexadecimal',
      { ...LAUNCH, masterKey: `g${MASTER_KEY.slice(1)}` },
    ],
    ['a master key with a space before it', { ...LAUNCH, masterKey: ` ${MASTER_KEY}` }],
    ['a master key with a newline after it', { ...LAUNCH, masterKey: `${MASTER_KEY}\n` }],
  ])('refuses %s', (_name, fields) => {
    const error = errorOf(() => parseLaunchLine(JSON.stringify(fields)));
    expect(error.message).toBe(NO_MASTER_KEY);
  });

  test('refuses a master key of 60,000 characters in under a second', () => {
    const masterKey = 'a'.repeat(LONG_MASTER_KEY_CHARACTERS);
    const startedAt = performance.now();
    const error = errorOf(() => parseLaunchLine(JSON.stringify({ ...LAUNCH, masterKey })));
    expect(performance.now() - startedAt).toBeLessThan(QUICK_REFUSAL_MS);
    expect(error.message).toBe(NO_MASTER_KEY);
  });

  test('reads the service folder and the program folder', () => {
    expectLaunchOf(parseLaunchLine(LINE));
  });

  describe.each([
    ['service folder', 'serviceFolder', NO_SERVICE_FOLDER],
    ['program folder', 'programFolder', NO_PROGRAM_FOLDER],
  ])('refuses a line whose %s', (_name, field, message) => {
    test.each(BAD_FOLDERS)('%s, without quoting the line', (_case, folder) => {
      const line = JSON.stringify({ ...LAUNCH, [field]: folder });
      const error = errorOf(() => parseLaunchLine(line));
      expect(error.message).toBe(message);
      // A boolean, so a failure does not print the line, which holds the master key.
      expect(String(error.stack).includes(line)).toBe(false);
    });
  });

  test('ignores a field it does not know', () => {
    const text = JSON.stringify({ ...LAUNCH, fieldOfLaterVersion: 'ignored' });
    expectLaunchOf(parseLaunchLine(text));
  });
});
