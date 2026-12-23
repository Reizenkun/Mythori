import { resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { describe, expect, test, vi } from 'vitest';
import { readLaunchLine } from '../../src/tools/launch-line.ts';
import { whenStopAsked } from '../../src/tools/stop-line.ts';

const UNKNOWN_LINE = 'backend: a line on standard input that is not the stop line was ignored\n';
const INPUT_ENDED = 'backend: standard input ended; a stop can no longer be asked\n';
const LAUNCH_LINE = `${JSON.stringify({
  token: 'a'.repeat(64),
  windowOrigin: 'http://tauri.localhost',
  masterKey: 'b'.repeat(64),
  serviceFolder: resolve('service'),
  programFolder: resolve('program'),
})}\n`;

// The first byte of a character of two bytes.
const HALF_CHARACTER = Buffer.from([0xc3]);

// The streams here live in the test's own process, so a wait ends within a few turns; the limits
// only end a hung one.
const JOURNAL_LIMIT_MS = 10_000;
const TEST_LIMIT_MS = 30_000;

type Chunks = ReadonlyArray<string | Buffer>;

/** A reader of the stop line on a stream, with what it wrote and whether it has resolved. */
interface Reading {
  journal: string[];
  asked: Promise<void>;
  isAsked: () => boolean;
}

function readStop(input: PassThrough): Reading {
  const journal: string[] = [];
  let isResolved = false;
  const asked = whenStopAsked(input, (text) => {
    journal.push(text);
  }).then(() => {
    isResolved = true;
  });
  return { journal, asked, isAsked: () => isResolved };
}

/** Reads the launch line and hands the stream to the stop line's reader, as the entry does. */
async function readBoth(input: PassThrough): Promise<Reading> {
  const handedOver = Promise.withResolvers<Reading>();
  await readLaunchLine(input, () => {
    handedOver.resolve(readStop(input));
  });
  return handedOver.promise;
}

/** Writes each chunk on a turn of its own, so the reader gets it as a chunk of its own. */
async function feed(input: PassThrough, chunks: Chunks): Promise<void> {
  for (const chunk of chunks) {
    input.write(chunk);
    await nextTurn();
  }
}

function untilJournaled(reading: Reading, line: string): Promise<void> {
  return vi.waitFor(() => expect(reading.journal).toContain(line), { timeout: JOURNAL_LIMIT_MS });
}

/** Ends the input and waits until the reader has seen the end, so all that came before it is read. */
async function endAndExpectPending(input: PassThrough, reading: Reading): Promise<void> {
  input.end();
  await untilJournaled(reading, INPUT_ENDED);
  await nextTurn();
  expect(reading.isAsked()).toBe(false);
}

describe('whenStopAsked', { timeout: TEST_LIMIT_MS }, () => {
  test.each<[string, Chunks]>([
    ['a whole line', ['stop\n']],
    ['a line that ends with a carriage return and a newline', ['stop\r\n']],
    ['a line split over chunks', ['st', 'op', '\n']],
    ['a line break split over chunks', ['stop\r', '\n']],
  ])('resolves on %s', async (_name, chunks) => {
    const input = new PassThrough();
    const reading = readStop(input);
    await feed(input, chunks);
    await reading.asked;
    expect(reading.journal).toEqual([]);
  });

  test.each<[string, Chunks]>([
    ['an unknown line', ['x\nstop\n']],
    ['two empty lines', ['\n\nstop\n']],
    ['a line of 1,000 characters in 100 chunks', [...Array(100).fill('x'.repeat(10)), '\nstop\n']],
  ])(
    'resolves on the stop line after %s and tells of an unknown line once',
    async (_name, chunks) => {
      const input = new PassThrough();
      const reading = readStop(input);
      await feed(input, chunks);
      await reading.asked;
      expect(reading.journal).toEqual([UNKNOWN_LINE]);
    },
  );

  test('looks at nothing that follows the stop line in its chunk', async () => {
    const input = new PassThrough();
    const reading = readStop(input);
    await feed(input, ['stop\nfoo\n']);
    await reading.asked;
    expect(reading.journal).toEqual([]);
  });

  test('does not tell of an end that comes right after the stop line', async () => {
    const input = new PassThrough();
    const reading = readStop(input);
    input.end('stop\n');
    await reading.asked;
    await nextTurn();
    expect(reading.journal).toEqual([]);
  });

  test('leaves the stream paused, and silent when it fails later', async () => {
    const input = new PassThrough();
    const reading = readStop(input);
    await feed(input, ['stop\n']);
    await reading.asked;
    expect(input.isPaused()).toBe(true);
    expect(input.listenerCount('data')).toBe(0);
    expect(input.listenerCount('end')).toBe(0);
    expect(input.listenerCount('error')).toBe(1);
    expect(() => input.emit('error', new Error('the pipe broke'))).not.toThrow();
    expect(reading.journal).toEqual([]);
  });

  test.each<[string, Chunks]>([
    ['a space before it', [' stop\n']],
    ['upper case', ['STOP\n']],
    ['a space after it', ['stop \n']],
    ['the word twice', ['stopstop\n']],
    ['the word twice, in two chunks', ['stop', 'stop\n']],
    ['a character after its carriage return, in chunks', ['stop\r', 'x', '\n']],
  ])('does not take a line with %s for the stop line', async (_name, chunks) => {
    const input = new PassThrough();
    const reading = readStop(input);
    await feed(input, chunks);
    await endAndExpectPending(input, reading);
    expect(reading.journal).toEqual([UNKNOWN_LINE, INPUT_ENDED]);
  });

  test('does not take the word with no newline before the end for the stop line', async () => {
    const input = new PassThrough();
    const reading = readStop(input);
    await feed(input, ['stop']);
    await endAndExpectPending(input, reading);
    expect(reading.journal).toEqual([INPUT_ENDED]);
  });

  test('tells of two unknown lines once', async () => {
    const input = new PassThrough();
    const reading = readStop(input);
    await feed(input, ['one\n', 'two\n']);
    await endAndExpectPending(input, reading);
    expect(reading.journal).toEqual([UNKNOWN_LINE, INPUT_ENDED]);
  });

  test('tells why the input failed, once, and stays pending', async () => {
    const input = new PassThrough();
    const reading = readStop(input);
    input.emit('error', new Error('the pipe broke'));
    input.emit('error', new Error('the pipe broke again'));
    await nextTurn();
    expect(reading.isAsked()).toBe(false);
    expect(reading.journal).toEqual([
      'backend: standard input failed: the pipe broke; a stop can no longer be asked\n',
    ]);
    expect(input.listenerCount('data')).toBe(0);
    expect(input.listenerCount('end')).toBe(0);
  });

  test('reads a stream that was paused before', async () => {
    const input = new PassThrough();
    input.pause();
    const reading = readStop(input);
    await feed(input, ['stop\n']);
    await reading.asked;
  });

  test('reads a stream whose chunks are bytes', async () => {
    const input = new PassThrough();
    const chunks: unknown[] = [];
    input.on('data', (chunk) => chunks.push(chunk));
    const reading = readStop(input);
    await feed(input, [Buffer.from('stop\n')]);
    await reading.asked;
    expect(chunks).toEqual([Buffer.from('stop\n')]);
  });

  test('puts nothing that came on the input into the journal', async () => {
    const marker = 'marker-7c1e';
    const input = new PassThrough();
    const reading = readStop(input);
    await feed(input, [`${marker}\n`, `stop${marker}\n`, marker]);
    await endAndExpectPending(input, reading);
    expect(reading.journal.join('')).not.toContain(marker);
  });
});

describe('whenStopAsked after readLaunchLine on one stream', { timeout: TEST_LIMIT_MS }, () => {
  test('resolves on a stop line that came in the chunk of the launch line', async () => {
    const input = new PassThrough();
    const launching = readLaunchLine(input);
    await feed(input, [`${LAUNCH_LINE}stop\n`]);
    await launching;
    const reading = readStop(input);
    await reading.asked;
    expect(reading.journal).toEqual([]);
  });

  test('resolves on a stop line that began in the chunk of the launch line', async () => {
    const input = new PassThrough();
    const launching = readLaunchLine(input);
    await feed(input, [`${LAUNCH_LINE}st`]);
    await launching;
    const reading = readStop(input);
    await feed(input, ['op\n']);
    await reading.asked;
    expect(reading.journal).toEqual([]);
  });

  // The stream holds the half character until the next chunk. Were it dropped in between, the
  // line would read as the stop line.
  test('does not take a line broken by half a character for the stop line', async () => {
    const input = new PassThrough();
    const launching = readLaunchLine(input);
    await feed(input, [Buffer.concat([Buffer.from(`${LAUNCH_LINE}st`), HALF_CHARACTER])]);
    await launching;
    const reading = readStop(input);
    await feed(input, ['op\n']);
    await endAndExpectPending(input, reading);
    expect(reading.journal).toEqual([UNKNOWN_LINE, INPUT_ENDED]);
  });
});

// On a stream of the test's own: Node can tell of its end or its failure within the ticks that
// follow the launch line, before the continuation of any promise runs.
describe('whenStopAsked called in the hand-over of readLaunchLine', {
  timeout: TEST_LIMIT_MS,
}, () => {
  test('tells of an input that had ended before the launch line was read', async () => {
    const input = new PassThrough();
    input.end(LAUNCH_LINE);
    const reading = await readBoth(input);
    await untilJournaled(reading, INPUT_ENDED);
    await nextTurn();
    expect(reading.isAsked()).toBe(false);
    expect(reading.journal).toEqual([INPUT_ENDED]);
  });

  test('resolves on a stop line of an input that had ended before the read, and does not tell of the end', async () => {
    const input = new PassThrough();
    input.end(`${LAUNCH_LINE}stop\n`);
    const reading = await readBoth(input);
    await reading.asked;
    await nextTurn();
    expect(reading.journal).toEqual([]);
  });

  test('tells of an input that fails right after the launch line, and no error escapes', async () => {
    const escaped = vi.fn();
    process.on('uncaughtException', escaped);
    try {
      const input = new PassThrough();
      input.once('data', () => {
        process.nextTick(() => input.destroy(new Error('the pipe broke')));
      });
      const readings = readBoth(input);
      // From the event loop, as a real input comes: there Node runs the tick above before the
      // continuation of a promise. A write from this test's own code would run it after.
      setImmediate(() => input.write(LAUNCH_LINE));
      const reading = await readings;
      const failed =
        'backend: standard input failed: the pipe broke; a stop can no longer be asked\n';
      await untilJournaled(reading, failed);
      await nextTurn();
      expect(reading.isAsked()).toBe(false);
      expect(reading.journal).toEqual([failed]);
      expect(escaped).not.toHaveBeenCalled();
    } finally {
      process.off('uncaughtException', escaped);
    }
  });
});
