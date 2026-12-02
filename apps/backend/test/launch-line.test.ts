import { PassThrough } from 'node:stream';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { describe, expect, test } from 'vitest';
import { MAX_LAUNCH_LINE_LENGTH, parseLaunchLine, readLaunchLine } from '../src/launch-line.ts';

const TOKEN = '0123456789abcdef'.repeat(4);
const WINDOW_ORIGIN = 'http://tauri.localhost';
const LAUNCH = { token: TOKEN, windowOrigin: WINDOW_ORIGIN };
const LINE = JSON.stringify(LAUNCH);

const TEN_MEGABYTES = 10 * 1024 * 1024;
const QUICK_REFUSAL_MS = 1000;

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

describe('readLaunchLine', () => {
  test('reads a whole line, then stops listening and pauses the stream', async () => {
    const input = new PassThrough();
    const reading = readLaunchLine(input);
    await feed(input, [`${LINE}\n`]);
    await expect(reading).resolves.toEqual(LAUNCH);
    expect(input.listenerCount('data')).toBe(0);
    expect(input.listenerCount('end')).toBe(0);
    expect(input.isPaused()).toBe(true);
  });

  test('joins a line split over chunks', async () => {
    const input = new PassThrough();
    const reading = readLaunchLine(input);
    await feed(input, [LINE.slice(0, 10), LINE.slice(10, 40), `${LINE.slice(40)}\n`]);
    await expect(reading).resolves.toEqual(LAUNCH);
  });

  test('drops the text that came after the newline in the same chunk', async () => {
    const input = new PassThrough();
    const reading = readLaunchLine(input);
    await feed(input, [`${LINE}\nnot a launch line\n`]);
    await expect(reading).resolves.toEqual(LAUNCH);
    expect(input.read()).toBeNull();
  });

  test('reads a line that ends with a carriage return and a newline', async () => {
    const input = new PassThrough();
    const reading = readLaunchLine(input);
    await feed(input, [`${LINE}\r\n`]);
    await expect(reading).resolves.toEqual(LAUNCH);
  });

  test('counts a multi-byte character split over chunks as one character', async () => {
    // The line is exactly as long as the limit allows, so a split character read as two
    // replacement characters would push it over and the line would be refused.
    const euro = Buffer.from('€');
    const head = `{"token":"${TOKEN}","windowOrigin":"${WINDOW_ORIGIN}","note":"`;
    const tail = '"}';
    const padding = 'x'.repeat(MAX_LAUNCH_LINE_LENGTH - head.length - 1 - tail.length);
    const input = new PassThrough();
    const reading = readLaunchLine(input);
    await feed(input, [
      `${head}${padding}`,
      euro.subarray(0, 1),
      Buffer.concat([euro.subarray(1), Buffer.from(`${tail}\n`)]),
    ]);
    await expect(reading).resolves.toEqual(LAUNCH);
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

  test('ignores a field it does not know', () => {
    const text = JSON.stringify({ ...LAUNCH, fieldOfLaterVersion: 'ignored' });
    expect(parseLaunchLine(text)).toEqual(LAUNCH);
  });
});
